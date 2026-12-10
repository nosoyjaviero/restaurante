import uuid

from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        ("orders", "0017_orderitem_delivered_at_orderitem_delivered_by_and_more"),
    ]

    operations = [
        migrations.CreateModel(
            name="GuestTablePresence",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("client_id", models.UUIDField(unique=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                (
                    "session",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="guest_clients",
                        to="orders.tablesession",
                    ),
                ),
            ],
        ),
    ]
