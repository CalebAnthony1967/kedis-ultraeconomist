"""
Alembic environment script for KEDIS Sovereign Agentic Platform.
Supports both online PostgreSQL execution (via DATABASE_URL) and offline SQL emission.
"""

from __future__ import annotations

import os
from logging.config import fileConfig

try:
    from alembic import context
    from sqlalchemy import engine_from_config, pool
except ImportError:  # pragma: no cover - lightweight environments without SQLAlchemy/Alembic installed
    context = None
    engine_from_config = None
    pool = None


def get_database_url() -> str:
    return (
        os.environ.get("DATABASE_URL")
        or os.environ.get("SUPABASE_DB_URL")
        or "postgresql://postgres:postgres@localhost:5432/kedis_production"
    )


def run_migrations_offline() -> None:
    if context is None:
        raise RuntimeError("Alembic is required to run offline migrations.")
    url = get_database_url()
    context.configure(
        url=url,
        target_metadata=None,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    if context is None or engine_from_config is None or pool is None:
        raise RuntimeError("Alembic and SQLAlchemy are required to run online migrations.")
    config = context.config
    if config.config_file_name is not None:
        fileConfig(config.config_file_name)

    section = config.get_section(config.config_ini_section, {})
    section["sqlalchemy.url"] = get_database_url()
    connectable = engine_from_config(
        section,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=None)
        with context.begin_transaction():
            context.run_migrations()


if context is not None:  # pragma: no cover
    if context.is_offline_mode():
        run_migrations_offline()
    else:
        run_migrations_online()
