"""Cross-check GLM's ten multiple calls offline using the original BFCL adapter.

This fixed BFCL revision has no GLM-5.3 handler. Both arms use the same custom
JSON decoder and restore the exact original tool name before calling the AST
checker. Only the Qwen registry's underscore_to_dot=False setting is used.
"""

import argparse
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
BASELINE = HERE.parent / "week-9-10" / "bfcl"
ADAPTER = "f9e51149a9c88d7d0246935523eda3633f18280c604d749360559273ad61ba12"
MODEL = "zai-org/GLM-5.3"
PLAN = "d1bdf3b94eebe6125bd16d8899d08bf80f24aa3b5a78b579da3052b4df11cdcf"


def read_plan(directory, digest):
    raw = (directory / "expected-runs.json").read_bytes()
    assert sha256(raw).hexdigest() == digest, f"Wrong frozen plan in {directory}"
    return json.loads(raw)


def compare(opts):
    path = BASELINE / "check-ast.py"
    assert sha256(path.read_bytes()).hexdigest() == ADAPTER
    spec = spec_from_file_location("bfcl_crosscheck", path)
    adapter = module_from_spec(spec)
    spec.loader.exec_module(adapter)
    baseline = read_plan(BASELINE, adapter.PLAN)
    trial = read_plan(opts.archive, PLAN)
    assert baseline["generation"].pop("model") == "Qwen/Qwen3-8B"
    assert trial["generation"].pop("model") == MODEL
    for left, right in zip(baseline["rows"], trial["rows"], strict=True):
        assert left.pop("bodySha256") != right.pop("bodySha256")
    assert baseline == trial, "BFCL questions, reference options or settings differ"

    # Bind only this private module instance to GLM's pinned plan. The adapter
    # rechecks the archive hashes, raw BFCL blobs, control cases and row order.
    reference_plan = adapter.PLAN
    adapter.PLAN = PLAN
    with TemporaryDirectory(prefix="pa-glm-ast-") as temp:
        result = adapter.compare(opts, adapter.load_checker(opts.upstream, Path(temp)))
    result["model"] = MODEL
    result["registryMappingSource"] = result.pop("registry")
    result["registry"] = None
    result["nameMapping"] = "restore original names from plan, underscore_to_dot=False"
    result["officialModelHandler"] = False
    result["baselinePlanSha256"] = reference_plan
    result["adapterSha256"] = ADAPTER
    return result


if __name__ == "__main__":
    if not (__debug__ and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode):
        raise SystemExit("Use python -I -S -B without optimization")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path, help="Pinned bfcl_eval directory")
    parser.add_argument("--archive", type=Path, default=HERE / "bfcl")
    parser.add_argument("--inputs", type=Path, help="Optional exported multiple.jsonl and answers.jsonl")
    parser.add_argument("--write", type=Path, help="New JSON file only. Default is read-only comparison.")
    args = parser.parse_args()
    receipt = compare(args)
    if args.write:
        with args.write.open("x", encoding="utf8", newline="\n") as output:
            json.dump(receipt, output, indent=2)
            output.write("\n")
    else:
        assert receipt == json.loads((args.archive / "ast-crosscheck.json").read_text(encoding="utf8"))
    print(json.dumps(receipt, indent=2))
