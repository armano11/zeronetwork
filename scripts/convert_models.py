#!/usr/bin/env python3
"""
Model Conversion Script — Zero Network Auth System
===================================================
Converts EdgeFace-XS and MiniFASNetV2 from PyTorch → ONNX → TFLite.

Requirements (run once on a dev machine with GPU recommended):
    pip install torch torchvision onnx onnx-tf tensorflow numpy Pillow

Usage:
    python convert_models.py --edgeface_pt edgeface_xs_gamma_06.pt \
                              --minifas_pt minifasnet_v2.pth \
                              --out_dir ../assets/models/
"""

import argparse
import os
import numpy as np
import torch
import onnx
import tensorflow as tf
from pathlib import Path

# ─── EdgeFace-XS Model Definition (minimal) ──────────────────────────────────

class DepthwiseSeparable(torch.nn.Module):
    def __init__(self, in_ch, out_ch, stride=1):
        super().__init__()
        self.dw = torch.nn.Conv2d(in_ch, in_ch, 3, stride, 1, groups=in_ch, bias=False)
        self.pw = torch.nn.Conv2d(in_ch, out_ch, 1, bias=False)
        self.bn1 = torch.nn.BatchNorm2d(in_ch)
        self.bn2 = torch.nn.BatchNorm2d(out_ch)
        self.act = torch.nn.PReLU(out_ch)

    def forward(self, x):
        x = self.act(self.bn2(self.pw(self.bn1(self.dw(x)))))
        return x

class EdgeFaceXS(torch.nn.Module):
    """Approximation of EdgeFace-XS architecture for export purposes.
    Replace with the official weights from the EdgeFace repository."""
    def __init__(self, embedding_dim=512):
        super().__init__()
        self.stem = torch.nn.Sequential(
            torch.nn.Conv2d(3, 32, 3, 2, 1, bias=False),
            torch.nn.BatchNorm2d(32),
            torch.nn.PReLU(32),
        )
        self.layers = torch.nn.Sequential(
            DepthwiseSeparable(32, 64, 2),
            DepthwiseSeparable(64, 128, 2),
            DepthwiseSeparable(128, 128, 1),
            DepthwiseSeparable(128, 256, 2),
            DepthwiseSeparable(256, 256, 1),
            DepthwiseSeparable(256, 512, 2),
        )
        self.pool = torch.nn.AdaptiveAvgPool2d(1)
        self.fc = torch.nn.Linear(512, embedding_dim)
        self.bn = torch.nn.BatchNorm1d(embedding_dim)

    def forward(self, x):
        x = self.stem(x)
        x = self.layers(x)
        x = self.pool(x).flatten(1)
        x = self.bn(self.fc(x))
        # L2 normalise
        return torch.nn.functional.normalize(x, p=2, dim=1)


# ─── MiniFASNetV2 Model Definition (minimal) ─────────────────────────────────

class MiniFASNetV2(torch.nn.Module):
    """Lightweight FAS net for export. Load official weights from:
    https://github.com/minivision-ai/Silent-Face-Anti-Spoofing"""
    def __init__(self, num_classes=3):
        super().__init__()
        self.features = torch.nn.Sequential(
            torch.nn.Conv2d(3, 16, 3, 2, 1, bias=False),
            torch.nn.BatchNorm2d(16), torch.nn.ReLU(),
            torch.nn.Conv2d(16, 32, 3, 2, 1, groups=16, bias=False),
            torch.nn.BatchNorm2d(32), torch.nn.ReLU(),
            torch.nn.Conv2d(32, 64, 3, 2, 1, groups=32, bias=False),
            torch.nn.BatchNorm2d(64), torch.nn.ReLU(),
            torch.nn.AdaptiveAvgPool2d(1),
        )
        self.classifier = torch.nn.Linear(64, num_classes)

    def forward(self, x):
        x = self.features(x).flatten(1)
        return self.classifier(x)


# ─── Conversion Helpers ───────────────────────────────────────────────────────

def export_to_onnx(model, dummy_input, onnx_path, input_names, output_names):
    model.eval()
    torch.onnx.export(
        model, dummy_input, onnx_path,
        opset_version=13,
        input_names=input_names,
        output_names=output_names,
        dynamic_axes=None,
    )
    onnx.checker.check_model(onnx.load(onnx_path))
    print(f"  ✓ ONNX exported → {onnx_path}")


def onnx_to_tflite_float16(onnx_path, saved_model_dir, tflite_path):
    """EdgeFace-XS: float16 quantisation (~2MB)"""
    import onnx
    from onnx_tf.backend import prepare

    tf_rep = prepare(onnx.load(onnx_path))
    tf_rep.export_graph(saved_model_dir)

    converter = tf.lite.TFLiteConverter.from_saved_model(saved_model_dir)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    converter.target_spec.supported_types = [tf.float16]
    tflite_model = converter.convert()

    with open(tflite_path, "wb") as f:
        f.write(tflite_model)

    size_mb = os.path.getsize(tflite_path) / 1_048_576
    print(f"  ✓ TFLite (float16) → {tflite_path}  [{size_mb:.2f} MB]")


def onnx_to_tflite_int8(onnx_path, saved_model_dir, tflite_path, calib_dir=None):
    """MiniFASNetV2: INT8 full quantisation (<1MB)"""
    import onnx
    from onnx_tf.backend import prepare

    tf_rep = prepare(onnx.load(onnx_path))
    tf_rep.export_graph(saved_model_dir)

    converter = tf.lite.TFLiteConverter.from_saved_model(saved_model_dir)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]

    def representative_data_gen():
        """Generate calibration samples from calib_dir or random data."""
        if calib_dir and Path(calib_dir).exists():
            from PIL import Image
            images = list(Path(calib_dir).glob("*.jpg")) + list(Path(calib_dir).glob("*.png"))
            for img_path in images[:200]:
                img = Image.open(img_path).resize((80, 80)).convert("RGB")
                arr = np.array(img, dtype=np.float32) / 127.5 - 1.0
                yield [arr[np.newaxis, ...]]
        else:
            print("  ⚠ No calibration dir — using random data (accuracy may vary)")
            for _ in range(100):
                yield [np.random.uniform(-1, 1, (1, 80, 80, 3)).astype(np.float32)]

    converter.representative_dataset = representative_data_gen
    converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    converter.inference_input_type = tf.int8
    converter.inference_output_type = tf.int8

    tflite_model = converter.convert()
    with open(tflite_path, "wb") as f:
        f.write(tflite_model)

    size_kb = os.path.getsize(tflite_path) / 1024
    print(f"  ✓ TFLite (INT8) → {tflite_path}  [{size_kb:.1f} KB]")


# ─── Main ─────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Convert models to TFLite")
    parser.add_argument("--edgeface_pt", default="edgeface_xs_gamma_06.pt")
    parser.add_argument("--minifas_pt", default="minifasnet_v2.pth")
    parser.add_argument("--out_dir", default="../assets/models/")
    parser.add_argument("--calib_dir", default=None, help="Dir with calibration face images for INT8")
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path("/tmp/zeronet_conversion")
    tmp_dir.mkdir(parents=True, exist_ok=True)

    # ── EdgeFace-XS ──────────────────────────────────────────────────────────
    print("\n[1/2] Converting EdgeFace-XS → TFLite (float16)")
    edgeface_model = EdgeFaceXS(embedding_dim=512)
    if Path(args.edgeface_pt).exists():
        state = torch.load(args.edgeface_pt, map_location="cpu")
        edgeface_model.load_state_dict(state, strict=False)
        print(f"  ✓ Loaded weights from {args.edgeface_pt}")
    else:
        print(f"  ⚠ Weights not found at {args.edgeface_pt} — using random weights for shape validation")

    dummy_face = torch.randn(1, 3, 112, 112)
    onnx_path = str(tmp_dir / "edgeface.onnx")
    export_to_onnx(
        edgeface_model, dummy_face, onnx_path,
        ["input_face"], ["embedding"],
    )
    onnx_to_tflite_float16(
        onnx_path,
        str(tmp_dir / "edgeface_saved_model"),
        str(out_dir / "edgeface_xs_gamma_06.tflite"),
    )

    # ── MiniFASNetV2 ─────────────────────────────────────────────────────────
    print("\n[2/2] Converting MiniFASNetV2 → TFLite (INT8)")
    minifas_model = MiniFASNetV2(num_classes=3)
    if Path(args.minifas_pt).exists():
        state = torch.load(args.minifas_pt, map_location="cpu")
        minifas_model.load_state_dict(state, strict=False)
        print(f"  ✓ Loaded weights from {args.minifas_pt}")
    else:
        print(f"  ⚠ Weights not found at {args.minifas_pt} — using random weights for shape validation")

    dummy_fas = torch.randn(1, 3, 80, 80)
    onnx_fas_path = str(tmp_dir / "minifas.onnx")
    export_to_onnx(
        minifas_model, dummy_fas, onnx_fas_path,
        ["input_face"], ["logits"],
    )
    onnx_to_tflite_int8(
        onnx_fas_path,
        str(tmp_dir / "minifas_saved_model"),
        str(out_dir / "minifasnet_v2_int8.tflite"),
        calib_dir=args.calib_dir,
    )

    print("\n✅ Conversion complete!")
    print(f"   Models written to: {out_dir.resolve()}")
    print("\nNext steps:")
    print("  1. Copy the official pre-trained weights for both models")
    print("  2. Re-run with --edgeface_pt and --minifas_pt pointing to real weights")
    print("  3. Run: npx react-native run-android  or  npx react-native run-ios")


if __name__ == "__main__":
    main()
