from django.db import migrations


def seed_legacy_bar_chairs(apps, schema_editor):
    Configuration = apps.get_model("floorplan", "FloorPlanConfiguration")
    configuration = Configuration.objects.filter(pk=1).first()
    if not configuration:
        return

    changed = False
    for floor in configuration.floors:
        bar = floor.get("bar")
        if not isinstance(bar, dict) or "chairs" in bar:
            continue

        used_ids = {
            item["id"]
            for item in floor.get("tables", []) + floor.get("looseChairs", [])
        }
        first_id = max(used_ids, default=0) + 1
        width = bar["width"]
        first_x = bar["x"] - width / 2
        chair_y = min(94, max(6, bar["y"] - bar["height"] / 2 - 5))
        bar["chairs"] = [
            {
                "id": first_id + index,
                "x": min(98, max(2, first_x + width * (index + 1) / 5)),
                "y": chair_y,
                "angle": 180,
                "qrEnabled": True,
            }
            for index in range(4)
        ]
        changed = True

    if changed:
        configuration.save(update_fields=["floors"])


class Migration(migrations.Migration):

    dependencies = [
        ("floorplan", "0005_make_loose_chair_ids_unique"),
    ]

    operations = [
        migrations.RunPython(seed_legacy_bar_chairs, migrations.RunPython.noop),
    ]
