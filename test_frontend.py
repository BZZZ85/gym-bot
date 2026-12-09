import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from webapp.main import ROOT, mount_frontend


class FrontendDeploymentTests(unittest.TestCase):
    def assert_asset(self, response, name):
        expected = (ROOT / "static" / name).read_text(encoding="utf-8")
        self.assertEqual(response.text.replace("\r\n", "\n"), expected)

    def test_missing_static_folder_still_serves_the_full_app(self):
        with tempfile.TemporaryDirectory() as temporary:
            application = FastAPI()
            mount_frontend(application, Path(temporary) / "missing-static")
            with TestClient(application) as client:
                for route, name, media in (("/", "index.html", "text/html"),
                                          ("/app.js", "app.js", "application/javascript"),
                                          ("/voice.js", "voice.js", "application/javascript"),
                                          ("/styles.css", "styles.css", "text/css")):
                    with self.subTest(route=route):
                        response = client.get(route)
                        self.assertEqual(response.status_code, 200)
                        self.assertIn(media, response.headers["content-type"])
                        self.assert_asset(response, name)
                self.assertEqual(client.get("/api/nonexistent").status_code, 404)

    def test_partial_upload_uses_one_consistent_bundle(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            (directory / "index.html").write_text("old partial upload", encoding="utf-8")
            application = FastAPI()
            mount_frontend(application, directory)
            with TestClient(application) as client:
                self.assert_asset(client.get("/"), "index.html")
                self.assertEqual(client.get("/app.js").status_code, 200)

    def test_matching_static_folder_is_served_directly(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            for name in ("index.html", "app.js", "advanced.js", "voice.js", "styles.css", "manifest.json", "sw.js"):
                (directory / name).write_bytes((ROOT / "static" / name).read_bytes())
            application = FastAPI()
            mount_frontend(application, directory)
            with TestClient(application) as client:
                self.assert_asset(client.get("/"), "index.html")
                self.assertEqual(client.head("/app.js").status_code, 200)

    def test_previous_release_without_voice_commands_uses_current_design(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            for name in ("index.html", "app.js", "advanced.js", "styles.css", "manifest.json", "sw.js"):
                (directory / name).write_text("old release: " + name, encoding="utf-8")
            application = FastAPI()
            mount_frontend(application, directory)
            with TestClient(application) as client:
                self.assert_asset(client.get("/"), "index.html")
                self.assert_asset(client.get("/styles.css"), "styles.css")


if __name__ == "__main__":
    unittest.main()
