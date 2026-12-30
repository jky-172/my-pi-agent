"""Compare archived structured calls with BFCL's Python AST checker. No model or task functions."""

import argparse
import ast
from hashlib import sha1, sha256
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import ModuleType, SimpleNamespace

REVISION = "f7cf7359b7ac615a0b294831c5ba2bc95ee4a000"
MODEL = "Qwen/Qwen3-8B-FC"
PLAN = "751edb3de6210001e8ed88f96f819cddb1a46d65dd9b094fff1f8268c42c437d"
CONFIG = "constants/model_config.py"
BLOBS = {
    "constants/enums.py": "7400315f045419d4a8a28525f3999c1844f5e9af",
    CONFIG: "b1621ec3cd516bdd8db501c4a492ed753eafcf08",
    "constants/type_mappings.py": "fdbdde48402f8f2812b146f9b7341b6aae9e55b8",
    "eval_checker/ast_eval/ast_checker.py": "160fd75cfc8b2b7ef9f83a244f81da0fe0244e39",
    "eval_checker/ast_eval/type_convertor/java_type_converter.py": "7d2b141dfcb8e527df6424893e60a833eb69f3e1",
    "eval_checker/ast_eval/type_convertor/js_type_converter.py": "4205b92e05af83d2e61a7bf4bd2530718b57acee",
}


def verified(path, blob):
    raw = path.read_bytes().replace(b"\r\n", b"\n")
    for data in (raw, raw.removesuffix(b"\n")):
        if sha1(f"blob {len(data)}\0".encode() + data).hexdigest() == blob:
            return data
    raise ValueError(f"Unexpected upstream blob for {path}")


def load_checker(upstream, isolated):
    # Copy only allowlisted files to an empty directory. No upstream package initializers or provider imports.
    for name, digest in BLOBS.items():
        source = verified(upstream / name, digest)
        if name == CONFIG:
            tree = ast.parse(source)
            continue
        path = isolated / "bfcl_eval" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(source)

    # ast_checker uses exactly one registry field. Read that literal without importing any inference handlers.
    flags = [
        attr.value.value
        for node in ast.walk(tree) if isinstance(node, ast.Dict)
        for key, item in zip(node.keys, node.values)
        if isinstance(key, ast.Constant) and key.value == MODEL and isinstance(item, ast.Call)
        for attr in item.keywords if attr.arg == "underscore_to_dot" and isinstance(attr.value, ast.Constant)
    ]
    assert flags == [False]
    config = ModuleType("bfcl_eval.constants.model_config")
    config.MODEL_CONFIG_MAPPING = {MODEL: SimpleNamespace(underscore_to_dot=flags[0])}
    sys.modules[config.__name__] = config
    sys.path.insert(0, str(isolated))
    from bfcl_eval.constants.enums import Language
    from bfcl_eval.eval_checker.ast_eval.ast_checker import ast_checker

    def check(question, calls, truth):
        return ast_checker(question["function"], calls, truth, Language.PYTHON, "multiple", MODEL)

    return check


def adapt(spec, output):
    if output["status"] != "ok" or output["finish"] not in ("stop", "tool_calls"):
        raise ValueError("Not a completed response")
    names = {t["wire"]: t["original"] for t in spec["names"]}
    calls = []
    for index, proposal in enumerate(output["calls"]):
        # Match the exact wire name. Never repair a misspelling or execute an expression.
        if proposal["index"] != index or proposal["name"] not in names:
            raise ValueError("Unrecognized call")
        args = json.loads(proposal["arguments"])
        if not isinstance(args, dict):
            raise ValueError("Arguments must be a JSON object")
        calls.append({names[proposal["name"]]: args})
    return calls


def compare(args, check):
    def read(name):
        return (args.archive / name).read_text(encoding="utf8")

    manifest = json.loads(read("manifest.json"))
    for name in ("expected-runs.json", "observations.jsonl", "scores.json"):
        assert sha256(read(name).encode()).hexdigest() == manifest["files"][name]
    assert manifest["files"]["expected-runs.json"] == PLAN
    plan = json.loads(read("expected-runs.json"))
    assert plan["revision"] == REVISION

    def dataset(name):
        ref = plan["sources"][name]
        path = (args.inputs / f"{name}.jsonl") if args.inputs else (args.upstream / "data" / ref["file"])
        lines = verified(path, ref["blob"]).splitlines()
        return {json.loads(line)["id"]: line for line in lines}

    questions = dataset("multiple")
    answers = dataset("answers")
    # Positive and negative controls on the excluded format example. Neither counts as a result.
    sample = json.loads(questions["multiple_0"])
    truth = json.loads(answers["multiple_0"])["ground_truth"]
    assert check(sample, [{"triangle_properties.get": {"side1": 5, "side2": 4, "side3": 3}}], truth)["valid"]
    assert not check(sample, [{"triangle_properties.get": {"side1": 5, "side2": 4, "side3": "3"}}], truth)["valid"]

    rows = []
    observations = [json.loads(line) for line in read("observations.jsonl").splitlines()]
    custom = json.loads(read("scores.json"))["scores"]
    for spec, record, score in zip(plan["rows"], observations, custom, strict=True):
        key = spec["id"]
        assert key == record["id"] == score["id"]
        if spec["kind"] != "multiple":
            continue
        assert sha256(questions[key]).hexdigest() == spec["sourceSha256"]
        assert sha256(answers[key]).hexdigest() == spec["answerSha256"]
        try:
            calls = adapt(spec, record["output"])
        except ValueError:
            result = {"valid": False, "error_type": "adapter_rejected"}
        else:
            result = check(json.loads(questions[key]), calls, json.loads(answers[key])["ground_truth"])
        rows.append({
            "id": key, "custom": score["exact"], "ast": result["valid"],
            "error": None if result["valid"] else result["error_type"],
        })
    assert len(rows) == 10
    return {
        "scope": "multiple only, custom JSON decoder + unmodified BFCL Python AST checker",
        "revision": REVISION,
        "registry": MODEL,
        "input": {name: manifest["files"][name] for name in ("expected-runs.json", "observations.jsonl", "scores.json")},
        "upstreamBlobs": BLOBS,
        "n": len(rows),
        "custom": sum(row["custom"] for row in rows),
        "ast": sum(row["ast"] for row in rows),
        "adapterRejected": sum(row["error"] == "adapter_rejected" for row in rows),
        "differences": [row["id"] for row in rows if row["custom"] != row["ast"]],
        "rows": rows,
    }


if __name__ == "__main__":
    if not (__debug__ and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode):
        raise SystemExit("Use python -I -S -B without optimization")
    parser = argparse.ArgumentParser()
    parser.add_argument("upstream", type=Path, help="Pinned bfcl_eval directory")
    parser.add_argument("--archive", type=Path, default=Path(__file__).parent)
    parser.add_argument("--inputs", type=Path, help="Optional exported multiple.jsonl and answers.jsonl")
    parser.add_argument("--write", type=Path, help="New JSON file only. Default is read-only comparison.")
    opts = parser.parse_args()
    with TemporaryDirectory(prefix="pa-ast-") as temp:
        result = compare(opts, load_checker(opts.upstream, Path(temp)))
    if opts.write:
        with opts.write.open("x", encoding="utf8", newline="\n") as f:
            json.dump(result, f, indent=2)
            f.write("\n")
    else:
        assert result == json.loads((opts.archive / "ast-crosscheck.json").read_text(encoding="utf8"))
    print(json.dumps(result, indent=2))
