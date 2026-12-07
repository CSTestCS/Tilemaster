# Tilemaster

<p align="center">
  <a href="https://github.com/CSTestCS/Tilemaster/raw/claude/dreamy-lamport-i9o6lh/dist/Tilemaster-windows.zip">
    <img src="https://img.shields.io/badge/Download-Tilemaster%20for%20Windows%20(.zip)-2f7ae5?style=for-the-badge&logo=windows&logoColor=white" alt="Download Tilemaster for Windows (.zip)">
  </a>
</p>

A Windows desktop app for making **seamless tiling textures** and **tiling them up** to any resolution.

## Download / build

* **From GitHub Actions:** every push runs the *Build Windows exe* workflow. Open the run under the
  **Actions** tab and download the `Tilemaster-windows` artifact. It contains
  * `Tilemaster-<version>-portable.exe`: a single file you can run with no install
  * `Tilemaster-<version>-setup.exe`: an installer
* **Build it yourself** (Node.js 20+):
  ```
  npm install
  npm run dist:win          # portable + installer, written to dist/
  npm start                 # run without packaging
  ```

## Modes

### Tile Maker
The canvas is surrounded by **8 live previews** of itself, so you see exactly how the texture tiles.

* **Layers:** import images as layers (`+ Image`, drag-and-drop or Ctrl+V), or add empty layers.
* **Wrap-around:** move a layer (Move tool, drag or arrow keys) past any edge and the part that leaves
  the canvas comes back on the opposite side, matching how it overlaps the previews.
  The brush and eraser wrap the same way, so you can paint straight over seams.
* Per-layer opacity, blend modes, flip, rotate, resize, duplicate, merge down and flatten.
* **Offset ½** shifts everything by half the canvas so seams move to the middle where they are easy to fix.
* Eyedropper (I, or Alt+click with the brush), pan (Space / middle mouse / H), wheel to zoom.

### Tile Up
Set **X** and **Y**: the texture is repeated that many times along each axis and the canvas grows to fit.
For example, a 4×4 texture with X = 3, Y = 4 gives a 12×16 canvas.

Then set the **output resolution** (width/height, aspect lock, 25%–400% presets) and choose
**Smooth (antialiased)**, **Nearest neighbor (no antialiasing)** or **Pixel-center sampling** resampling. Pixel-center sampling gives each new pixel the exact colour at the centre of the area it covers in the original. Use it to shrink upscaled pixel art back to clean pixels (for example a 1024×1024 picture of a 16×16 texture, back to 16×16). Smooth resampling
treats the image as tiling, so the result stays seamless. **Apply to Document** makes the result
the new canvas so you can keep editing it.

## Export
**Export PNG** (Ctrl+E) saves a PNG. All visible layers are merged automatically. In Tile Up mode it
exports the tiled and resized result.

## Shortcuts
| Key | Action |
|---|---|
| Ctrl+O / Ctrl+N | Open texture / new blank canvas |
| Ctrl+E | Export PNG |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| V B E I H | Move, Brush, Eraser, Eyedropper, Pan |
| [ / ] | Brush size |
| Arrows (+Shift) | Nudge layer 1 px (10 px) |
| + / − / 0 / 1 | Zoom in / out / fit / 1:1 |
| Delete | Delete layer |
| F12 | Developer tools |
