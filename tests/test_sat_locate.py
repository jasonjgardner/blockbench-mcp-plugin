import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/blockbench-substance/scripts"))
import sat_locate


class LocateTests(unittest.TestCase):
    def test_painter_and_cli_prefer_path_over_install_roots(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path_dir = root / "path"
            install = root / "install"
            path_dir.mkdir()
            install.mkdir()
            for name in ("substance3dpainter", "sbsrender"):
                for directory in (path_dir, install):
                    executable = directory / name
                    executable.touch()
                    executable.chmod(0o755)
            with patch.dict(os.environ, {"PATH": str(path_dir)}), patch("sat_locate.platform.system", return_value="Linux"):
                self.assertEqual(sat_locate.find_painter([install]), path_dir / "substance3dpainter")
                self.assertEqual(sat_locate.find_tool("sbsrender", [install]), path_dir / "sbsrender")

    def test_painter_falls_back_to_roots_on_each_platform(self):
        for system, names in sat_locate.PAINTER_NAMES.items():
            with self.subTest(system=system), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                executable = root / names[0]
                executable.parent.mkdir(parents=True, exist_ok=True)
                executable.touch()
                with patch("sat_locate.platform.system", return_value=system), patch("sat_locate.shutil.which", return_value=None):
                    self.assertEqual(sat_locate.find_painter([root]), executable)

    def test_macos_checks_executable_name_on_path(self):
        with patch("sat_locate.platform.system", return_value="Darwin"), patch("sat_locate.shutil.which", return_value="/custom/Adobe Substance 3D Painter") as which:
            self.assertEqual(sat_locate.find_painter([]), Path("/custom/Adobe Substance 3D Painter"))
            which.assert_called_once_with("Adobe Substance 3D Painter")


if __name__ == "__main__":
    unittest.main()
