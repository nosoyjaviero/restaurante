from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("orders", "0022_tableaccess_last_scanned_at"),
    ]

    operations = [
        migrations.AddField(
            model_name="tableaccess",
            name="accepting_guests",
            field=models.BooleanField(default=True),
        ),
    ]
