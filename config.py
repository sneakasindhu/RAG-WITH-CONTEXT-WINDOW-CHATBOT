import os
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent
ENV_FILE = PROJECT_ROOT / ".env"


def load_project_environment():
    return load_dotenv(dotenv_path=ENV_FILE, override=True)


load_project_environment()


class Config:
    @staticmethod
    def secret_key():
        load_project_environment()
        return os.getenv("FLASK_SECRET_KEY", "dev-only-change-this")

    @staticmethod
    def max_upload_mb():
        load_project_environment()
        return int(os.getenv("MAX_UPLOAD_MB", "25"))
