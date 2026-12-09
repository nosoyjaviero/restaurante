from django.db import migrations


def add_default_entrances(apps, schema_editor):
    Configuration = apps.get_model("floorplan", "FloorPlanConfiguration")
    configuration = Configuration.objects.filter(pk=1).first()
    if not configuration:
        return
    floors = configuration.floors
    changed = False
    for floor in floors:
        if "entrance" not in floor:
            floor["entrance"] = {"x": 86, "y": 82, "angle": 0}
            changed = True
    if changed:
        configuration.floors = floors
        configuration.save(update_fields=["floors"])


class Migration(migrations.Migration):

    dependencies = [
        ("floorplan", "0002_floorplanconfiguration_revision"),
    ]

    operations = [
        migrations.RunPython(add_default_entrances, migrations.RunPython.noop),
    ]
