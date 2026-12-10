from django.db import models


def default_floor_layout():
    return [
        {
            "id": "salon-principal",
            "name": "Salón principal",
            "tables": [
                {"id": 1, "x": 25, "y": 29, "seats": 4, "chairAngles": [0, 90, 180, 270], "shape": "round", "name": "Mesa 01"},
                {"id": 2, "x": 53, "y": 27, "seats": 2, "chairAngles": [0, 180], "shape": "round", "name": "Mesa 02"},
                {"id": 3, "x": 78, "y": 29, "seats": 4, "chairAngles": [0, 90, 180, 270], "shape": "square", "name": "Mesa 03"},
                {"id": 4, "x": 26, "y": 69, "seats": 6, "chairAngles": [0, 60, 120, 180, 240, 300], "shape": "square", "name": "Mesa 04"},
                {"id": 5, "x": 56, "y": 69, "seats": 4, "chairAngles": [0, 90, 180, 270], "shape": "round", "name": "Mesa 05"},
                {"id": 6, "x": 81, "y": 69, "seats": 2, "chairAngles": [0, 180], "shape": "round", "name": "Mesa 06"},
            ],
            "bar": {
                "name": "Bar",
                "x": 55,
                "y": 50,
                "width": 19,
                "height": 15,
                "chairs": [
                    {"id": 7, "x": 46, "y": 38, "angle": 180, "qrEnabled": True},
                    {"id": 8, "x": 52, "y": 38, "angle": 180, "qrEnabled": True},
                    {"id": 9, "x": 58, "y": 38, "angle": 180, "qrEnabled": True},
                    {"id": 10, "x": 64, "y": 38, "angle": 180, "qrEnabled": True},
                ],
            },
            "entrance": {"x": 86, "y": 82, "angle": 0},
        },
        {
            "id": "terraza",
            "name": "Terraza",
            "tables": [
                {"id": 1, "x": 28, "y": 31, "seats": 4, "chairAngles": [0, 90, 180, 270], "shape": "round", "name": "Mesa 01"},
                {"id": 2, "x": 67, "y": 31, "seats": 4, "chairAngles": [0, 90, 180, 270], "shape": "square", "name": "Mesa 02"},
                {"id": 3, "x": 48, "y": 69, "seats": 2, "chairAngles": [0, 180], "shape": "round", "name": "Mesa 03"},
            ],
            "bar": None,
            "entrance": {"x": 86, "y": 82, "angle": 0},
        },
    ]


class FloorPlanConfiguration(models.Model):
    id = models.PositiveSmallIntegerField(default=1, primary_key=True, editable=False)
    floors = models.JSONField(default=default_floor_layout)
    revision = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "distribución del restaurante"
        verbose_name_plural = "distribución del restaurante"

    @classmethod
    def get_current(cls):
        configuration, _ = cls.objects.get_or_create(pk=1)
        return configuration
