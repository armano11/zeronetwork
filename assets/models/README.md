# Model Assets

These `.tflite` files are bundled into the app at build time via Metro's
`require()` resolver. The Android build packs `assets/models/` automatically;
no Gradle change is required for new files in this directory.

## Files

| File | Size (B) | Input | Output | SHA-256 |
|------|---------:|-------|--------|---------|
| `edgeface_xxs_quantized.tflite` | 4,570,664 | `[1, 112, 112, 3]` float32, RGB, `[-1, 1]` | `[1, 512]` float32 (raw; L2-normalize at runtime) | `1e533ba0960ed474cf9bc8761f01c9afff8fd641b0ba0cdd51fd204efe69da93` |
| `minifasnet_v2.tflite` | 1,763,476 | `[1, 80, 80, 3]` float32, BGR, `[-1, 1]` | `[1, 3]` float32 (softmax over [print, real, replay]) | `9c7d626485a3c2b1106a94b7c8f56e7e8fea5d75ef2a789c82a89c27fa026fb3` |

Verify with PowerShell:

```powershell
Get-FileHash -Algorithm SHA256 .\assets\models\edgeface_xxs_quantized.tflite
Get-FileHash -Algorithm SHA256 .\assets\models\minifasnet_v2.tflite
```

## Sources

- **EdgeFace-XXS** — placed by the user (`final_edgeface_xxs.tflite`,
  downloaded from the EdgeFace repo at
  https://github.com/otroshi/edgeface).
- **MiniFASNetV2** —
  `https://raw.githubusercontent.com/feni-katharotiya/Silent-Face-Anti-Spoofing-TFLite/master/converted_models/tflite_f32/2.7_80x80_MiniFASNetV2.tflite`
  (commit as of 2026-06-02).

## Preprocessing

- **EdgeFace-XXS**: crop a 112×112 face ROI, RGB, scale to `[-1, 1]`
  (`x = (rgb / 127.5) - 1`), HWC. No mean/std subtraction — the model
  was exported with a stem that absorbs the `[-1, 1]` range.
- **MiniFASNetV2**: crop an 80×80 face ROI, **BGR** (channels reversed
  by the source repo's inference script), scale to `[-1, 1]`
  (`x = (bgr / 127.5) - 1`), HWC. The output index 1 is "real face".

Both pipelines are implemented in `src/ai/preprocessing.ts`.
