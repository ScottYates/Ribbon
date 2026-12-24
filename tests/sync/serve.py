"""Real server for the sync tests: serve.py DB PORT_FILE"""
import sys
from pathlib import Path

from werkzeug.serving import WSGIRequestHandler, make_server

sys.path.insert(0, str(Path(__file__).parents[2] / "server"))
from ribbon.app import create_app  # noqa: E402

WSGIRequestHandler.log_request = lambda *a, **k: None
WSGIRequestHandler.protocol_version = "HTTP/1.1"
app = create_app(sys.argv[1], admin="u0")
server = make_server("127.0.0.1", int(sys.argv[2]) if len(sys.argv) > 2 else 0, app, threaded=True)
print(server.server_port, flush=True)
server.serve_forever()
