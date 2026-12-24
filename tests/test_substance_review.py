import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/blockbench-substance/scripts"))
import painter_remote
import prep_maps
from PIL import Image


class SubstanceReviewTests(unittest.TestCase):
    def test_painter_result_failure_controls_status(self):
        def post(_host, _port, _kind, source, _timeout):
            Path(source).write_text('{"ok": false, "error": "failed"}')
            return 200, "null"

        output = io.StringIO()
        with patch.object(sys, "argv", ["painter_remote.py", "--python", "PAINTER_RESULT", "--result"]), \
             patch.object(painter_remote, "post", side_effect=post), contextlib.redirect_stdout(output), \
             self.assertRaises(SystemExit) as exit_code:
            painter_remote.main()
        self.assertEqual(exit_code.exception.code, 1)
        self.assertFalse(json.loads(output.getvalue())["ok"])

    def test_palette_colors_and_transparency(self):
        with tempfile.TemporaryDirectory() as directory:
            image = Image.new("P", (2, 1))
            image.putpalette([255, 0, 0, 0, 255, 0] + [0] * 762)
            image.putdata([0, 1])
            path = Path(directory) / "palette.png"
            image.save(path)
            self.assertEqual(prep_maps.to_image(prep_maps.load_float(path)).getpixel((0, 0)), (255, 0, 0))
            image.save(path, transparency=1)
            output = prep_maps.to_image(prep_maps.load_float(path))
            self.assertEqual(output.getpixel((0, 0)), (255, 0, 0, 255))
            self.assertEqual(output.getpixel((1, 0)), (0, 255, 0, 0))


if __name__ == "__main__":
    unittest.main()
