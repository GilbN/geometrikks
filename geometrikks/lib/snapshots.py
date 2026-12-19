"""One database snapshot for a response built from several statements."""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession, async_scoped_session


async def begin_snapshot(session: AsyncSession | async_scoped_session[AsyncSession]) -> None:
    """Start the session's transaction at REPEATABLE READ. Call it before the first statement.

    Raises:
        RuntimeError: The session already began a transaction, so the level cannot change.
    """
    current = session if isinstance(session, AsyncSession) else session()
    if current.in_transaction():
        # SQLAlchemy would only warn and run the rest at READ COMMITTED.
        raise RuntimeError("begin_snapshot() must run before the session's first statement")
    await session.connection(execution_options={"isolation_level": "REPEATABLE READ"})
