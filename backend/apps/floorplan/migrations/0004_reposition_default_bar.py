from django.db import migrations


def reposition_default_bar(apps, schema_editor):
    Configuration = apps.get_model("floorplan", "FloorPlanConfiguration")
    configuration = Configuration.objects.filter(pk=1).first()
    if not configuration:
        return

    changed = False
    for floor in configuration.floors:
        bar = floor.get("bar")
        first_table = next(
            (table for table in floor.get("tables", []) if table.get("id") == 1),
            None,
        )
        if (
            bar == {"name": "Bar", "x": 20, "y": 24, "width": 19, "height": 15}
            and first_table
            and first_table.get("x") == 25
            and first_table.get("y") == 29
        ):
            bar["x"] = 55
            bar["y"] = 50
            changed = True

    if changed:
        configuration.save(update_fields=["floors"])


class Migration(migrations.Migration):

    dependencies = [
        ("floorplan", "0003_add_default_entrances"),
    ]

    operations = [
        migrations.RunPython(reposition_default_bar, migrations.RunPython.noop),
    ]
