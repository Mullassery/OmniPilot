"""Signing key and mock-OTP rules for the playground backend manager."""

import pytest

from app import config
from app.auth import otp_service as otp_module
from app.config import Settings

STRONG = "x" * 48


def test_production_refuses_to_start_without_a_key(monkeypatch):
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    with pytest.raises(ValueError, match="JWT_SECRET_KEY"):
        Settings(APP_ENV="production", _env_file=None)


@pytest.mark.parametrize(
    "key", ["artemis-cos-production-super-secret-key-change-in-prod", "short-key"]
)
def test_production_refuses_published_or_short_keys(key):
    with pytest.raises(ValueError, match="JWT_SECRET_KEY"):
        Settings(APP_ENV="production", JWT_SECRET_KEY=key, _env_file=None)


def test_production_accepts_a_strong_key():
    assert Settings(APP_ENV="production", JWT_SECRET_KEY=STRONG, _env_file=None).JWT_SECRET_KEY == STRONG


def test_development_gets_a_random_key_per_process(monkeypatch):
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    a = Settings(APP_ENV="development", _env_file=None).JWT_SECRET_KEY
    b = Settings(APP_ENV="development", _env_file=None).JWT_SECRET_KEY
    assert a != b and len(a) >= 32
    assert a not in config.PUBLISHED_JWT_KEYS


@pytest.mark.parametrize("env,enabled", [("development", True), ("test", True), ("production", False), ("staging", False)])
def test_mock_otp_only_in_development(monkeypatch, env, enabled):
    settings = Settings(APP_ENV=env, JWT_SECRET_KEY=STRONG, _env_file=None)
    monkeypatch.setattr(otp_module, "settings", settings)
    service = otp_module.OTPService()
    assert service.verify_otp("ada@example.com", settings.DEV_MOCK_OTP) is enabled
    code = service.generate_otp("ada@example.com")
    assert (code == settings.DEV_MOCK_OTP) is enabled
    assert service.verify_otp("ada@example.com", code)
