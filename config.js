// Public endpoint URL only. Never put API keys or secrets in this file.
window.READY72_CONFIG = {
  API_URL: ["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? window.location.origin
    : "https://ready72-outage-decision.aimeepink17.workers.dev"
};

