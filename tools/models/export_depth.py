import sys, torch, onnx, numpy as np
from onnx import numpy_helper
sys.path.insert(0, '/home/claude/dl/dav2')
from depth_anything_v2.dpt import DepthAnythingV2
m = DepthAnythingV2(encoder='vits', features=64, out_channels=[48, 96, 192, 384])
src = onnx.load('/home/claude/dl/da/fp32.onnx')
w = {i.name: torch.from_numpy(numpy_helper.to_array(i).copy()) for i in src.graph.initializer}
sd = m.state_dict()
missing = [k for k in sd if k not in w]
extra = [k for k in w if k not in sd]
print('missing', len(missing), missing[:5]); print('extra', len(extra), extra[:5])
m.load_state_dict({k: w[k] for k in sd if k in w}, strict=False)
m.eval()
H, W = 448, 252
x = torch.randn(1, 3, H, W)
torch.onnx.export(m, x, '/home/claude/dl/da/vits_448x252.onnx', input_names=['image'], output_names=['depth'], opset_version=17, do_constant_folding=True)
print('exported')
