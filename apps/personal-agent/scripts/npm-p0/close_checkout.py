"""The checkout service is the only one with an augmented read-only cache mount."""
import json
from pathlib import Path
import sys

from checkout_cache import execute
from close_worker import accept


if __name__ == "__main__":
    print(json.dumps(accept(*sys.argv[1:], executor=execute, script=Path(__file__).resolve())))
