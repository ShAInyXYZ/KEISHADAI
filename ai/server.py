"""
KEISHADAI — Local AI Server
Runs Gemma 4 via llama-cpp-python, exposes OpenAI-compatible endpoints.
"""

import os
import sys
import json
import signal
from pathlib import Path
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# ── Config ──
MODEL_PATH = os.environ.get(
    "KEISHADAI_MODEL",
    str(Path(__file__).parent.parent / "model" / "gemma-4-E2B-it-Q5_K_M.gguf")
)
HOST = os.environ.get("KEISHADAI_HOST", "127.0.0.1")
PORT = int(os.environ.get("KEISHADAI_PORT", "8421"))
GPU_LAYERS = int(os.environ.get("KEISHADAI_GPU_LAYERS", "-1"))  # -1 = all layers on GPU
CONTEXT_SIZE = int(os.environ.get("KEISHADAI_CTX", "32768"))

# ── Model singleton ──
llm = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Load model on startup, release on shutdown."""
    global llm
    from llama_cpp import Llama

    print(f"[KEISHADAI] Loading model: {MODEL_PATH}")
    print(f"[KEISHADAI] GPU layers: {GPU_LAYERS}, context: {CONTEXT_SIZE}")

    if not Path(MODEL_PATH).exists():
        print(f"[KEISHADAI] ERROR: Model not found at {MODEL_PATH}")
        sys.exit(1)

    llm = Llama(
        model_path=MODEL_PATH,
        n_ctx=CONTEXT_SIZE,
        n_gpu_layers=GPU_LAYERS,
        n_threads=8,
        verbose=False,
    )
    print(f"[KEISHADAI] Model loaded successfully")
    yield
    del llm
    print("[KEISHADAI] Model unloaded")


app = FastAPI(title="KEISHADAI", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Request/Response models ──

class Message(BaseModel):
    role: str = "user"
    content: str

class ChatRequest(BaseModel):
    messages: list[Message]
    max_tokens: int = Field(default=1024, ge=1, le=8192)
    temperature: float = Field(default=0.7, ge=0.0, le=2.0)
    system: str | None = None

class ChatResponse(BaseModel):
    content: str
    tokens_used: int
    model: str


# ── System prompts for manga-specific tasks ──

SYSTEM_PROMPTS = {
    "default": "You are KEISHADAI, an assistant for manga, webtoon, and manhwa creation. Be concise and creative.",

    "dialogue": """You are a manga dialogue writer. Given a scene description, write natural dialogue for the characters.
Format each line as: CHARACTER: "Dialogue"
Keep it punchy and dramatic — this is manga, not a novel.""",

    "describe_panel": """You are a manga panel director. Given a scene description, output a detailed visual description for an image generator.
Include: camera angle, framing, lighting, character pose, expression, background details, mood.
Be specific and visual. Output one paragraph, no headers.""",

    "script_to_panels": """You are a manga storyboard planner. Given a script/scenario text, break it into individual panel descriptions.
For each panel output:
PANEL N: [visual description]
DIALOGUE: [if any]
SFX: [if any]
Keep panels concise. Think about pacing — action needs more panels, dialogue can be denser.""",

    "character_profile": """You are a character designer for manga. Given a character name and context from a scenario, create a character profile.
Include: appearance, personality, clothing style, distinguishing features, voice/speech patterns.
Be specific enough for an artist to draw them consistently.""",

    "colorize_prompt": """You are a colorist director. Given a manga panel description, suggest a color palette and coloring approach.
Include: dominant colors, accent colors, lighting direction, mood, any special color effects (e.g., warm flashback, cold present).""",
}


# ── Endpoints ──

@app.get("/health")
async def health():
    return {"status": "ok", "model": Path(MODEL_PATH).name, "gpu_layers": GPU_LAYERS}


@app.post("/chat", response_model=ChatResponse)
async def chat(req: ChatRequest):
    if llm is None:
        raise HTTPException(503, "Model not loaded")

    # Build prompt
    system = req.system or SYSTEM_PROMPTS["default"]
    messages = [{"role": "system", "content": system}]
    for msg in req.messages:
        messages.append({"role": msg.role, "content": msg.content})

    try:
        result = llm.create_chat_completion(
            messages=messages,
            max_tokens=req.max_tokens,
            temperature=req.temperature,
            repeat_penalty=1.1,
        )
        content = result["choices"][0]["message"]["content"]
        tokens = result["usage"]["total_tokens"]
        return ChatResponse(
            content=content,
            tokens_used=tokens,
            model=Path(MODEL_PATH).stem,
        )
    except Exception as e:
        raise HTTPException(500, f"Inference error: {str(e)}")


@app.post("/task/{task_name}", response_model=ChatResponse)
async def task(task_name: str, req: ChatRequest):
    """Run a predefined manga task with its specialized system prompt."""
    if task_name not in SYSTEM_PROMPTS:
        raise HTTPException(404, f"Unknown task: {task_name}. Available: {list(SYSTEM_PROMPTS.keys())}")

    req.system = SYSTEM_PROMPTS[task_name]
    return await chat(req)


@app.get("/tasks")
async def list_tasks():
    """List available manga-specific tasks."""
    return {
        name: desc[:80] + "..." if len(desc) > 80 else desc
        for name, desc in SYSTEM_PROMPTS.items()
    }


# ── Entry point ──

def main():
    print(f"[KEISHADAI] Starting server on {HOST}:{PORT}")
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
