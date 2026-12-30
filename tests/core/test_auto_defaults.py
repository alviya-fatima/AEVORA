"""Tests for config-less first-run defaults."""

from __future__ import annotations

from openjarvis.core import config as config_module
from openjarvis.core.config import JarvisConfig, load_config


def _clear_env(monkeypatch):
    for name in (
        "GROK_CLI_MODEL",
        "SUPERMEMORY_API_KEY",
        "SUPERMEMORY_KEY",
        "SUPERMEMORY_NAMESPACE",
        "AEVORA_DISABLE_AUTO_CONFIG",
    ):
        monkeypatch.delenv(name, raising=False)


def test_apply_first_run_defaults_uses_grok_and_supermemory(monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(config_module, "_find_grok_cli_binary", lambda: "grok.exe")
    monkeypatch.setenv("GROK_CLI_MODEL", "grok-4.7")
    monkeypatch.setenv("SUPERMEMORY_API_KEY", "sm-key")
    monkeypatch.setenv("SUPERMEMORY_NAMESPACE", "alex")
    cfg = JarvisConfig()

    config_module._apply_first_run_defaults(cfg)

    assert cfg.engine.default == "grok"
    assert cfg.intelligence.default_model == "grok-4.7"
    assert cfg.memory.enabled is True
    assert cfg.memory.backend == "supermemory"
    assert cfg.memory.supermemory_namespace == "alex"


def test_apply_first_run_defaults_without_grok_or_key_leaves_defaults(monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(config_module, "_find_grok_cli_binary", lambda: None)
    cfg = JarvisConfig()

    config_module._apply_first_run_defaults(cfg)

    assert cfg.engine.default == "ollama"
    assert cfg.intelligence.default_model == ""
    assert cfg.memory.enabled is False
    assert cfg.memory.backend == "local"
    assert cfg.memory.supermemory_namespace == "aevora"


def test_load_config_missing_file_applies_first_run_defaults(tmp_path, monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(config_module, "_find_grok_cli_binary", lambda: "grok.exe")
    monkeypatch.setenv("GROK_CLI_MODEL", "grok-4.7")
    monkeypatch.setenv("SUPERMEMORY_KEY", "sm-key")
    missing = tmp_path / "missing.toml"

    cfg = load_config(missing)

    assert not missing.exists()
    assert cfg.engine.default == "grok"
    assert cfg.intelligence.default_model == "grok-4.7"
    assert cfg.memory.enabled is True
    assert cfg.memory.backend == "supermemory"


def test_load_config_first_run_defaults_can_be_disabled(tmp_path, monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setenv("AEVORA_DISABLE_AUTO_CONFIG", "1")
    monkeypatch.setattr(config_module, "_find_grok_cli_binary", lambda: "grok.exe")
    monkeypatch.setenv("SUPERMEMORY_API_KEY", "sm-key")

    cfg = load_config(tmp_path / "missing.toml")

    assert cfg.engine.default != "grok"
    assert cfg.intelligence.default_model != "grok-4.7"
    assert cfg.memory.enabled is False


def test_load_config_existing_file_is_not_overridden(tmp_path, monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(config_module, "_find_grok_cli_binary", lambda: "grok.exe")
    monkeypatch.setenv("SUPERMEMORY_API_KEY", "sm-key")
    path_file = tmp_path / "config.toml"
    path_file.write_text('[engine]\ndefault = "ollama"\n', encoding="utf-8")

    cfg = load_config(path_file)

    assert cfg.engine.default == "ollama"
    assert cfg.intelligence.default_model == ""
    assert cfg.memory.enabled is False
