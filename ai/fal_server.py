"""
KEISHADAI — fal.ai Image Generation Server
Separate from Gemma. Handles all fal.ai API calls server-side.
Port: 8422
"""

import os
import base64
import httpx
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# ── Config ──
HOST = os.environ.get("FAL_SERVER_HOST", "127.0.0.1")
PORT = int(os.environ.get("FAL_SERVER_PORT", "8422"))
FAL_KEY = os.environ.get("FAL_KEY", "")

FAL_QUEUE = "https://queue.fal.run"
FAL_PLATFORM = "https://api.fal.ai/v1"

from fastapi.responses import StreamingResponse
import asyncio as _asyncio
from collections import deque

app = FastAPI(title="KEISHADAI-FAL")

# Log buffer for real-time streaming
log_buffer: deque = deque(maxlen=100)
log_event = _asyncio.Event()

def fal_log(msg: str):
    """Log a message and notify any SSE listeners."""
    import datetime
    ts = datetime.datetime.now().strftime("%H:%M:%S")
    entry = f"[{ts}] {msg}"
    print(entry)
    log_buffer.append(entry)
    log_event.set()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Shared HTTP client with connection pooling
client = httpx.AsyncClient(timeout=300.0)


def fal_headers():
    return {"Authorization": f"Key {FAL_KEY}", "Content-Type": "application/json"}


# ── Models ──

class SetKeyRequest(BaseModel):
    key: str

class GenerateRequest(BaseModel):
    model: str  # e.g. "fal-ai/nano-banana-2"
    prompt: str
    aspect_ratio: str = "auto"
    resolution: str = "1K"
    num_images: int = 1
    image_urls: list[str] = []  # ref images (already uploaded CDN URLs)
    image_data: list[str] = []  # ref images as base64 data URLs (will be uploaded)

class UploadRequest(BaseModel):
    data_url: str  # base64 data URL
    filename: str = "image.png"


# ── Model endpoint mapping ──

MODELS = {
    "fal-ai/nano-banana-2": {
        "generate": "fal-ai/nano-banana-2", "edit": "fal-ai/nano-banana-2/edit",
        "resolution": True, "ar_param": "aspect_ratio",
    },
    "fal-ai/nano-banana-pro": {
        "generate": "fal-ai/nano-banana-pro", "edit": "fal-ai/nano-banana-pro/edit",
        "resolution": True, "ar_param": "aspect_ratio",
    },
    "fal-ai/bytedance/seedream/v5/lite/text-to-image": {
        "generate": "fal-ai/bytedance/seedream/v5/lite/text-to-image", "edit": "fal-ai/bytedance/seedream/v5/lite/edit",
        "resolution": False, "ar_param": "image_size",
    },
    "fal-ai/bytedance/seedream/v4/text-to-image": {
        "generate": "fal-ai/bytedance/seedream/v4/text-to-image", "edit": "fal-ai/bytedance/seedream/v4/edit",
        "resolution": False, "ar_param": "image_size",
    },
    "fal-ai/flux-2-pro": {
        "generate": "fal-ai/flux-2-pro", "edit": "fal-ai/flux-2-pro/edit",
        "resolution": False, "ar_param": "image_size_custom",
    },
    "fal-ai/flux-pro/v1.1-ultra": {
        "generate": "fal-ai/flux-pro/v1.1-ultra", "edit": "fal-ai/flux-pro/v1.1-ultra",
        "resolution": False, "ar_param": "aspect_ratio",
    },
    "fal-ai/gpt-image-1/text-to-image": {
        "generate": "fal-ai/gpt-image-1/text-to-image", "edit": "fal-ai/gpt-image-1/edit-image",
        "resolution": False, "ar_param": "size",
    },
    "fal-ai/ideogram/v3": {
        "generate": "fal-ai/ideogram/v3", "edit": "fal-ai/ideogram/v3/edit",
        "resolution": False, "ar_param": "aspect_ratio",
    },
    "fal-ai/ideogram/v2": {
        "generate": "fal-ai/ideogram/v2", "edit": "fal-ai/ideogram/v2/edit",
        "resolution": False, "ar_param": "aspect_ratio",
    },
    "fal-ai/qwen-image-edit": {
        "generate": None, "edit": "fal-ai/qwen-image-edit",
        "resolution": False, "ar_param": "image_size", "edit_only": True,
    },
}

# AR value mapping: normalize our standard ratios to model-specific values
AR_MAP_IMAGE_SIZE = {
    "1:1": "square_hd", "4:3": "landscape_4_3", "3:4": "portrait_4_3",
    "16:9": "landscape_16_9", "9:16": "portrait_16_9",
    "3:2": "landscape_4_3", "2:3": "portrait_4_3",  # closest match
    "5:4": "square_hd", "4:5": "square_hd",
    "21:9": "landscape_16_9", "9:21": "portrait_16_9",
    "4:1": "landscape_16_9", "1:4": "portrait_16_9",
    "5:1": "landscape_16_9", "1:5": "portrait_16_9",
    "auto": "square_hd",
}

# Aspect ratios as (w, h) tuples for custom dimension calculation
AR_RATIOS = {
    "1:1": (1, 1), "4:3": (4, 3), "3:4": (3, 4),
    "16:9": (16, 9), "9:16": (9, 16), "3:2": (3, 2), "2:3": (2, 3),
    "5:4": (5, 4), "4:5": (4, 5), "21:9": (21, 9), "9:21": (9, 21),
    "4:1": (4, 1), "1:4": (1, 4), "5:1": (5, 1), "1:5": (1, 5), "auto": (1, 1),
}

# Long edge target per resolution tier
RES_LONG_EDGE = {"0.5K": 512, "1K": 1024, "2K": 2048, "4K": 4096}

def compute_custom_size(aspect_ratio: str, resolution: str) -> dict:
    """Compute pixel dimensions from aspect ratio and resolution target."""
    rw, rh = AR_RATIOS.get(aspect_ratio, (1, 1))
    long_edge = RES_LONG_EDGE.get(resolution, 1024)
    if rw >= rh:
        w = long_edge
        h = round(long_edge * rh / rw)
    else:
        h = long_edge
        w = round(long_edge * rw / rh)
    # Round to nearest 8 for GPU alignment
    w = (w // 8) * 8
    h = (h // 8) * 8
    return {"width": w, "height": h}

AR_MAP_GPT = {
    "1:1": "1024x1024", "4:3": "1536x1024", "3:4": "1024x1536",
    "16:9": "1536x1024", "9:16": "1024x1536",
    "3:2": "1536x1024", "2:3": "1024x1536",
    "5:4": "1024x1024", "4:5": "1024x1536",
    "21:9": "1536x1024", "auto": "auto",
}


# ── Endpoints ──

@app.get("/health")
async def health():
    return {"status": "ok", "key_set": bool(FAL_KEY), "models": list(MODELS.keys())}


@app.post("/set-key")
async def set_key(req: SetKeyRequest):
    global FAL_KEY
    FAL_KEY = req.key
    return {"status": "ok"}


@app.get("/models")
async def list_models():
    """Return model configs for the frontend."""
    return {
        "models": {
            "fal-ai/nano-banana-2": {
                "name": "Nano Banana 2",
                "group": "Nano Banana",
                "ratios": ["auto", "1:1", "5:4", "4:3", "3:2", "16:9", "21:9", "4:5", "3:4", "2:3", "9:16", "4:1", "1:4"],
                "resolutions": ["0.5K", "1K", "2K", "4K"],
                "pricing": {"0.5K": 0.06, "1K": 0.08, "2K": 0.12, "4K": 0.16},
            },
            "fal-ai/nano-banana-pro": {
                "name": "Nano Banana Pro",
                "group": "Nano Banana",
                "ratios": ["auto", "1:1", "5:4", "4:3", "3:2", "16:9", "21:9", "4:5", "3:4", "2:3", "9:16"],
                "resolutions": ["1K", "2K", "4K"],
                "pricing": {"1K": 0.15, "2K": 0.15, "4K": 0.30},
            },
            "fal-ai/bytedance/seedream/v5/lite/text-to-image": {
                "name": "Seedream 5.0",
                "group": "Seedream",
                "ratios": ["1:1", "4:3", "3:4", "16:9", "9:16"],
                "resolutions": [],
                "pricing": {"default": 0.035},
            },
            "fal-ai/bytedance/seedream/v4/text-to-image": {
                "name": "Seedream 4.0",
                "group": "Seedream",
                "ratios": ["1:1", "4:3", "3:4", "16:9", "9:16"],
                "resolutions": [],
                "pricing": {"default": 0.03},
            },
            "fal-ai/flux-2-pro": {
                "name": "FLUX 2 Pro",
                "group": "FLUX",
                "ratios": ["1:1", "5:4", "4:3", "3:2", "16:9", "21:9", "4:1", "4:5", "3:4", "2:3", "9:16", "1:4"],
                "resolutions": ["1K", "2K"],
                "pricing": {"1K": 0.03, "2K": 0.06},
            },
            "fal-ai/flux-pro/v1.1-ultra": {
                "name": "FLUX 1.1 Ultra",
                "group": "FLUX",
                "ratios": ["1:1", "4:3", "3:4", "16:9", "9:16", "21:9"],
                "resolutions": [],
                "pricing": {"default": 0.06},
            },
            "fal-ai/gpt-image-1/text-to-image": {
                "name": "GPT Image 1",
                "group": "GPT Image",
                "ratios": ["1:1", "4:3", "3:4"],
                "resolutions": [],
                "pricing": {"default": 0.042},
            },
            "fal-ai/ideogram/v3": {
                "name": "Ideogram v3",
                "group": "Ideogram",
                "ratios": ["1:1", "5:4", "4:3", "3:2", "16:9", "4:5", "3:4", "2:3", "9:16"],
                "resolutions": [],
                "pricing": {"default": 0.06},
            },
            "fal-ai/ideogram/v2": {
                "name": "Ideogram v2",
                "group": "Ideogram",
                "ratios": ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
                "resolutions": [],
                "pricing": {"default": 0.05},
            },
            "fal-ai/qwen-image-edit": {
                "name": "Qwen Image Edit",
                "group": "Qwen",
                "ratios": ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
                "resolutions": [],
                "pricing": {"default": 0.03},
                "edit_only": True,
            },
        }
    }


@app.get("/credits")
async def get_credits():
    if not FAL_KEY:
        raise HTTPException(400, "No API key set")
    try:
        res = await client.get(f"{FAL_PLATFORM}/account/billing?expand=credits", headers=fal_headers())
        res.raise_for_status()
        data = res.json()
        return data.get("credits", {})
    except Exception as e:
        raise HTTPException(502, f"Billing error: {str(e)}")


@app.post("/upload")
async def upload_file(req: UploadRequest):
    """Upload a base64 data URL to fal CDN, return the public URL."""
    if not FAL_KEY:
        raise HTTPException(400, "No API key set")

    # Parse data URL
    try:
        header, b64data = req.data_url.split(",", 1)
        content_type = header.split(":")[1].split(";")[0]
        file_bytes = base64.b64decode(b64data)
    except Exception:
        raise HTTPException(400, "Invalid data URL")

    # Initiate upload
    try:
        init_res = await client.post(
            "https://rest.alpha.fal.ai/storage/upload/initiate",
            headers=fal_headers(),
            json={"file_name": req.filename, "content_type": content_type},
        )
        init_res.raise_for_status()
        init_data = init_res.json()

        # Upload to presigned URL
        await client.put(
            init_data["upload_url"],
            content=file_bytes,
            headers={"Content-Type": content_type},
        )

        return {"url": init_data["file_url"]}
    except Exception as e:
        raise HTTPException(502, f"Upload error: {str(e)}")


@app.post("/generate")
async def generate(req: GenerateRequest):
    """Submit generation, poll until complete, return result."""
    if not FAL_KEY:
        raise HTTPException(400, "No API key set")

    model_def = MODELS.get(req.model)
    if not model_def:
        raise HTTPException(400, f"Unknown model: {req.model}")

    # Upload any base64 images first
    uploaded_urls = list(req.image_urls)  # start with already-uploaded URLs
    for data_url in req.image_data:
        try:
            upload_res = await upload_file(UploadRequest(data_url=data_url, filename="ref.png"))
            uploaded_urls.append(upload_res["url"])
        except Exception as e:
            fal_log(f" Upload failed: {e}")

    has_refs = len(uploaded_urls) > 0
    is_edit_only = model_def.get("edit_only", False)

    if is_edit_only and not has_refs:
        raise HTTPException(400, f"Model {req.model} is edit-only — a reference image is required")

    endpoint = model_def["edit"] if (has_refs or is_edit_only) else model_def["generate"]

    # Build request body — only include params each model supports
    body: dict = {"prompt": req.prompt}

    # num_images — most models support it
    if "gpt-image" not in req.model:
        body["num_images"] = req.num_images

    # output_format — most models support png
    if "gpt-image" not in req.model:
        body["output_format"] = "png"

    # safety_tolerance — nano-banana, ideogram, flux
    if "nano-banana" in req.model or "ideogram" in req.model or "flux" in req.model:
        body["safety_tolerance"] = "4"

    # limit_generations — nano-banana only
    if "nano-banana" in req.model:
        body["limit_generations"] = True

    # Aspect ratio / image size — model-specific param name
    ar_param = model_def.get("ar_param", "aspect_ratio")
    if req.aspect_ratio:
        if ar_param == "image_size_custom":
            body["image_size"] = compute_custom_size(req.aspect_ratio, req.resolution)
        elif ar_param == "image_size":
            body["image_size"] = AR_MAP_IMAGE_SIZE.get(req.aspect_ratio, "square_hd")
        elif ar_param == "size":
            body["size"] = AR_MAP_GPT.get(req.aspect_ratio, "auto")
        else:
            body["aspect_ratio"] = req.aspect_ratio

    # Resolution — nano-banana only
    if model_def.get("resolution") and req.resolution:
        body["resolution"] = req.resolution

    # Reference images — model-specific param name
    if has_refs:
        if "gpt-image" in req.model or "ideogram" in req.model or "qwen-image-edit" in req.model or "flux-pro/v1.1-ultra" in req.model:
            body["image_url"] = uploaded_urls[0]  # single image_url
        else:
            body["image_urls"] = uploaded_urls  # FLUX 2, nano-banana, seedream: image_urls array

    fal_log(f" Request body keys: {list(body.keys())}")

    # Submit to queue
    try:
        submit_res = await client.post(
            f"{FAL_QUEUE}/{endpoint}",
            headers=fal_headers(),
            json=body,
        )
        submit_res.raise_for_status()
        queue = submit_res.json()
    except Exception as e:
        raise HTTPException(502, f"Submit error: {str(e)}")

    # Poll until complete
    import asyncio
    fal_log(f" Polling queue: {queue.get('request_id', '?')}")
    for i in range(180):  # max 3 minutes
        await asyncio.sleep(1)
        try:
            status_res = await client.get(queue["status_url"], headers={"Authorization": f"Key {FAL_KEY}"})
            status_res.raise_for_status()
            status = status_res.json()
            if i % 10 == 0:
                fal_log(f" Poll #{i}: {status.get('status', '?')}")

            if status.get("status") == "COMPLETED":
                # Fetch result
                fal_log(f" Completed! Fetching result...")
                result_res = await client.get(queue["response_url"], headers={"Authorization": f"Key {FAL_KEY}"}, timeout=60.0)
                result_res.raise_for_status()
                data = result_res.json()

                # Normalize: ensure 'images' is always an array
                if "images" not in data or not isinstance(data.get("images"), list):
                    # Some models return { image: {...} } or { output: {...} }
                    if "image" in data and isinstance(data["image"], dict):
                        data["images"] = [data["image"]]
                    elif "output" in data and isinstance(data["output"], dict):
                        data["images"] = [data["output"]]
                    elif "output" in data and isinstance(data["output"], list):
                        data["images"] = data["output"]
                    else:
                        # Try to find any URL in the response
                        for key, val in data.items():
                            if isinstance(val, dict) and "url" in val:
                                data["images"] = [val]
                                break
                            elif isinstance(val, list) and len(val) > 0 and isinstance(val[0], dict) and "url" in val[0]:
                                data["images"] = val
                                break

                fal_log(f" Result keys: {list(data.keys())}, images: {len(data.get('images', []))}")

                # Download images immediately and convert to base64 data URLs
                # CDN URLs expire, so we must capture them now
                for img in data.get("images", []):
                    url = img.get("url", "")
                    if url and url.startswith("http"):
                        try:
                            fal_log(f" Downloading image: {url[:80]}...")
                            img_res = await client.get(url, timeout=30.0)
                            img_res.raise_for_status()
                            ct = img_res.headers.get("content-type", "image/png")
                            b64 = base64.b64encode(img_res.content).decode()
                            img["data_url"] = f"data:{ct};base64,{b64}"
                            fal_log(f" Downloaded {len(img_res.content)} bytes")
                        except Exception as dl_err:
                            fal_log(f" Download failed: {dl_err}")

                return data
        except Exception:
            continue

    raise HTTPException(504, "Generation timed out")


@app.get("/download")
async def download_image(url: str):
    """Download an image from fal CDN and return as base64 data URL."""
    try:
        res = await client.get(url, timeout=30.0)
        res.raise_for_status()
        content_type = res.headers.get("content-type", "image/png")
        b64 = base64.b64encode(res.content).decode()
        return {"data_url": f"data:{content_type};base64,{b64}"}
    except Exception as e:
        raise HTTPException(502, f"Download error: {str(e)}")


@app.get("/logs")
async def stream_logs():
    """SSE endpoint for real-time log streaming."""
    async def event_generator():
        last_idx = len(log_buffer)
        yield f"data: Connected to log stream\n\n"
        while True:
            log_event.clear()
            # Send any new entries
            current = list(log_buffer)
            if len(current) > last_idx:
                for entry in current[last_idx:]:
                    yield f"data: {entry}\n\n"
                last_idx = len(current)
            try:
                await _asyncio.wait_for(log_event.wait(), timeout=30)
            except _asyncio.TimeoutError:
                yield f": keepalive\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@app.get("/pricing")
async def get_pricing(endpoint_id: str | None = None):
    """Get pricing for one or all supported models."""
    if not FAL_KEY:
        raise HTTPException(400, "No API key set")
    try:
        ids = [endpoint_id] if endpoint_id else list(MODELS.keys())
        params = "&".join(f"endpoint_id={eid}" for eid in ids)
        res = await client.get(
            f"{FAL_PLATFORM}/models/pricing?{params}",
            headers=fal_headers(),
        )
        res.raise_for_status()
        return res.json()
    except Exception as e:
        raise HTTPException(502, str(e))


@app.get("/usage")
async def get_usage(days: int = 1):
    """Get usage records."""
    if not FAL_KEY:
        raise HTTPException(400, "No API key set")
    from datetime import datetime, timedelta
    since = (datetime.utcnow() - timedelta(days=days)).isoformat() + "Z"
    try:
        res = await client.get(f"{FAL_PLATFORM}/models/usage?since={since}&limit=100", headers=fal_headers())
        res.raise_for_status()
        return res.json()
    except Exception as e:
        raise HTTPException(502, str(e))


@app.get("/requests")
async def get_requests(endpoint: str = "fal-ai/nano-banana-2", limit: int = 20):
    """Get recent request history."""
    if not FAL_KEY:
        raise HTTPException(400, "No API key set")
    try:
        res = await client.get(
            f"{FAL_PLATFORM}/models/requests/by-endpoint?endpoint_id={endpoint}&limit={limit}",
            headers=fal_headers(),
        )
        res.raise_for_status()
        return res.json()
    except Exception as e:
        raise HTTPException(502, str(e))


# ── Entry point ──

def main():
    print(f"[KEISHADAI-FAL] Starting fal.ai server on {HOST}:{PORT}")
    print(f"[KEISHADAI-FAL] Key: {'set' if FAL_KEY else 'not set (use /set-key or FAL_KEY env)'}")
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
