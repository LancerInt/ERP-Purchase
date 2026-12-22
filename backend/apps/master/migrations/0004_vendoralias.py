from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        ('master', '0003_add_reorder_level'),
    ]

    operations = [
        migrations.CreateModel(
            name='VendorAlias',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('extracted_name', models.CharField(max_length=255)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('vendor', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='aliases', to='master.vendor')),
            ],
            options={
                'db_table': 'master_vendor_alias',
                'ordering': ['extracted_name'],
                'unique_together': {('extracted_name',)},
            },
        ),
    ]
