"""Local FinBERT inference. Only the explicit setup command contacts the Hub."""

import hashlib
import importlib.util
import os
from collections.abc import Callable
from functools import cached_property
from pathlib import Path

from ..models import Tone

MODEL = "ProsusAI/finbert"
REVISION = "0bc2ac10dda6929bcb1f77ccc43c7ec5c424f031"
WEIGHTS_SHA256 = "e5897858ff819aad7629b96ce521ae5477952d03634ef5dd30ed2d76357a9f00"
FILES = (
    "config.json",
    "special_tokens_map.json",
    "tokenizer_config.json",
    "vocab.txt",
    "model.safetensors",
)


class FinBERT:
    name = MODEL
    revision = REVISION

    def __init__(self, directory: Path) -> None:
        self.folder = directory / "models" / REVISION

    @property
    def available(self) -> bool:
        return all((self.folder / name).is_file() for name in FILES) and all(
            importlib.util.find_spec(name) is not None
            for name in ("torch", "transformers")
        )

    @cached_property
    def _predict(self) -> Callable[[list[str]], list[tuple[Tone, float]]]:
        import torch
        from transformers import BertForSequenceClassification, BertTokenizer

        with (self.folder / "model.safetensors").open("rb") as weights:
            if hashlib.file_digest(weights, "sha256").hexdigest() != WEIGHTS_SHA256:
                raise ValueError("Unexpected FinBERT weights")
        torch.set_num_threads(2)
        tokenizer = BertTokenizer.from_pretrained(self.folder, local_files_only=True)
        model = BertForSequenceClassification.from_pretrained(
            self.folder, local_files_only=True, use_safetensors=True
        )
        labels: tuple[Tone, ...] = ("positive", "negative", "neutral")
        if model.config.id2label != dict(enumerate(labels)):
            raise ValueError("Unexpected FinBERT label mapping")

        def predict(titles: list[str]) -> list[tuple[Tone, float]]:
            inputs = tokenizer(
                titles,
                padding=True,
                truncation=True,
                max_length=512,
                return_tensors="pt",
            )
            with torch.inference_mode():
                probabilities = model(**inputs).logits.softmax(dim=-1)
                scores, indices = probabilities.max(dim=-1)
            return [
                (labels[i], score)
                for i, score in zip(indices.tolist(), scores.tolist(), strict=True)
            ]

        return predict

    def score(self, titles: list[str]) -> list[tuple[Tone, float]]:
        return [
            prediction
            for start in range(0, len(titles), 8)
            for prediction in self._predict(titles[start : start + 8])
        ]


def prepare() -> None:
    if os.getenv("SENTIMENT_MODEL", MODEL).strip() != MODEL:
        raise SystemExit(f"Enable SENTIMENT_MODEL={MODEL} before preparing the model.")
    directory = Path(os.getenv("DATA_DIR") or "data")
    os.environ.setdefault("HF_HOME", str(directory / "models" / "hub"))
    from huggingface_hub import snapshot_download

    model = FinBERT(directory)
    snapshot_download(
        MODEL,
        revision=REVISION,
        local_dir=model.folder,
        allow_patterns=list(FILES),
        token=False,
    )
    result = model.score(["Stocks rallied and the British pound gained."])
    if result[0][0] != "positive":
        raise ValueError("Unexpected result on the FinBERT example")
    print(f"{MODEL} · {REVISION} · local inference verified")


if __name__ == "__main__":
    try:
        prepare()
    except Exception as exc:  # noqa: BLE001 - Hub errors can include signed URLs.
        raise SystemExit(
            f"FinBERT setup failed ({type(exc).__name__}). Check the sentiment extra, "
            "network access and available storage, then retry."
        ) from None
