"""Explicit PostgreSQL engine schema initialization or upgrade."""

from core import config, postgres_state


def main() -> None:
    url = config.settings.state_database_url
    if not url:
        raise SystemExit("ENGINE_STATE_DATABASE_URL is required")
    postgres_state.provision(url)
    print("Engine PostgreSQL state schema verified")


if __name__ == "__main__":
    main()
