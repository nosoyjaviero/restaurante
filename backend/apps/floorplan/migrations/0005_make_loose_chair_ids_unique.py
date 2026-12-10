from django.db import migrations


def make_loose_chair_ids_unique(apps, schema_editor):
    Configuration = apps.get_model("floorplan", "FloorPlanConfiguration")
    configuration = Configuration.objects.filter(pk=1).first()
    if not configuration:
        return

    changed = False
    for floor in configuration.floors:
        occupied = {
            item["id"]
            for item in floor.get("tables", []) + (floor.get("bar") or {}).get("chairs", [])
        }
        all_ids = occupied | {chair["id"] for chair in floor.get("looseChairs", [])}
        next_id = max(all_ids, default=0) + 1
        for chair in floor.get("looseChairs", []):
            if "qrEnabled" not in chair:
                chair["qrEnabled"] = True
                changed = True
            if chair["id"] in occupied:
                chair["id"] = next_id
                next_id += 1
                changed = True
            occupied.add(chair["id"])

    if changed:
        configuration.save(update_fields=["floors"])


class Migration(migrations.Migration):

    dependencies = [
        ("floorplan", "0004_reposition_default_bar"),
    ]

    operations = [
        migrations.RunPython(make_loose_chair_ids_unique, migrations.RunPython.noop),
    ]
