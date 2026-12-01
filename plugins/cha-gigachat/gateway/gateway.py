import os

import uvicorn
from fastapi import Depends, HTTPException, Request
from gpt2giga.app.factory import create_app
from gpt2giga.app_state import get_gigachat_client
from gpt2giga.auth import verify_api_key

creds = os.environ.get("GIGACHAT_CREDENTIALS", "").strip()
proxy_key = os.environ.get("CHA_GIGACHAT_LOCAL_KEY", "").strip()
if not creds or not proxy_key:
    raise SystemExit("Задайте GIGACHAT_CREDENTIALS и CHA_GIGACHAT_LOCAL_KEY перед запуском.")
os.environ.update({
    "GIGACHAT_CREDENTIALS": creds.strip().removeprefix("Basic ").strip(),
    "GIGACHAT_SCOPE": os.environ.get("GIGACHAT_SCOPE", "GIGACHAT_API_PERS"),
    "GIGACHAT_BASE_URL": "https://api.giga.chat/v1",
    "GIGACHAT_VERIFY_SSL_CERTS": "true",
    "GIGACHAT_USE_BUNDLED_CA": "true",
    "GPT2GIGA_MODE": "PROD",
    "GPT2GIGA_CORS_ALLOW_ORIGINS": "[]",
    "GPT2GIGA_ENABLE_API_KEY_AUTH": "true",
    "GPT2GIGA_API_KEY": proxy_key,
    "GPT2GIGA_PASS_MODEL": "true",
    "GPT2GIGA_LOG_LEVEL": "WARNING",
    "GPT2GIGA_TRAFFIC_LOG_ENABLED": "false",
})
app = create_app()

@app.get("/bb/balance", dependencies=[Depends(verify_api_key)])
async def balance(request: Request):
    client = get_gigachat_client(request)
    try:
        result = await client.aget_balance()
    except Exception as exc:
        # Some personal projects can use chat but have no prepaid balance endpoint.
        if getattr(exc, "status_code", None) == 403:
            await client.aget_models()
            return {"balance": None}
        raise HTTPException(status_code=502, detail="GigaChat balance unavailable") from None
    return {"balance": [{"usage": item.usage, "value": item.value} for item in result.balance]}

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=49837, log_level="warning", access_log=False)
