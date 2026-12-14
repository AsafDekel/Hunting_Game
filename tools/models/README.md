# How the model files were made

## `models/depth_anything_v2_vits_q8.onnx` (Depth Anything V2 Small, Apache-2.0)

Input `image` float32 `[1, 3, 448, 252]` (portrait, ImageNet mean/std), output `depth` `[1, 448, 252]`
relative inverse depth (bigger = nearer). 27 MB, 8-bit weights.

1. Weights: the ONNX release `depth_anything_v2_vits.onnx` (v2.0.0) of github.com/fabio-sim/Depth-Anything-ONNX
   (static 518×518, fp32, 99 MB). Its initializer names equal the PyTorch state-dict names.
2. `export_depth.py`: builds the model from github.com/DepthAnything/Depth-Anything-V2 (`vits`), loads those
   weights, exports at 448×252 (opset 17). In `depth_anything_v2/dpt.py` replace the torchvision import by
   `Compose = None` (not needed for export).
3. `onnxruntime.quantization.quantize_dynamic(..., weight_type=QuantType.QUInt8)`.

Checked on 3 real frames: correlation with the original 518×518 model 0.97–0.99, 8-bit vs fp32 0.998.
