from django.test import SimpleTestCase

from .models import default_floor_layout


class DefaultFloorLayoutTests(SimpleTestCase):
    def test_default_bar_has_independent_qr_enabled_seats(self):
        main_floor = default_floor_layout()[0]
        bar_chairs = main_floor["bar"]["chairs"]

        self.assertEqual(len(bar_chairs), 4)
        self.assertEqual(len({chair["id"] for chair in bar_chairs}), 4)
        self.assertTrue(all(chair["qrEnabled"] for chair in bar_chairs))
