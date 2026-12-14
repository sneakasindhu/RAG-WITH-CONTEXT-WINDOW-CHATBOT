import os

from flask import Flask, jsonify, render_template
from config import Config, load_project_environment

from backend.extensions import db
from backend.models import User
from backend.routes.api import api_bp


def create_app(test_config=None):
    load_project_environment()
    app = Flask(__name__, template_folder="frontend/templates", static_folder="frontend/static")
    app.config.update(
        SECRET_KEY=Config.secret_key(),
        SQLALCHEMY_DATABASE_URI=os.getenv(
            "DATABASE_URL",
            "sqlite:///" + os.path.abspath(os.path.join(app.root_path, "database", "chatbot.db")),
        ),
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        MAX_CONTENT_LENGTH=Config.max_upload_mb() * 1024 * 1024,
    )
    if test_config:
        app.config.update(test_config)

    db.init_app(app)
    app.register_blueprint(api_bp)

    os.makedirs(os.path.join(app.root_path, "database"), exist_ok=True)
    os.makedirs(os.path.join(app.root_path, "uploads", "documents"), exist_ok=True)
    os.makedirs(os.path.join(app.root_path, "vectorstore", "chroma"), exist_ok=True)

    with app.app_context():
        db.create_all()
        if not User.query.filter_by(username="guest").first():
            db.session.add(User(username="guest"))
            db.session.commit()

    @app.get("/")
    def index():
        return render_template("index.html")

    @app.get("/health")
    def health():
        from backend.services.rag_service import RagService
        from backend.services.groq_service import GroqService

        groq_status = GroqService.diagnostics()
        return jsonify(
            {
                "status": "ok",
                "database": "ready",
                "groq_configured": groq_status["api_key_detected"],
                "chroma": RagService.health(),
            }
        )

    @app.errorhandler(413)
    def file_too_large(_error):
        return jsonify({"error": "File is larger than the configured upload limit."}), 413

    return app


if __name__ == "__main__":
    app = create_app()
    app.run(
        host="127.0.0.1",
        port=5000,
        debug=os.getenv("FLASK_DEBUG", "").strip() == "1",
        use_reloader=False,
    )
