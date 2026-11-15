/* Aetherion Sprite Animator - game-ready version
 * Works with: humanoid_spritesheet_cutout.png and dragon_spritesheet_cutout.png
 * Usage:
 *   const anim = new AetherionAnimator(canvas, { image: 'humanoid_spritesheet_cutout.png', cols: 3, rows: 4 });
 *   anim.setPose(0, 0); // row, col
 *   anim.setAnimation('hover'); // none, bob, hover, pulse, sway
 *   anim.setDirection('left'); // front, left, right, back
 *   anim.play();
 */

class AetherionAnimator {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cols = opts.cols || 3;
    this.rows = opts.rows || 4;
    this.speed = opts.speed || 1;
    this.animation = 'none';
    this.direction = 'front';
    this.row = 0;
    this.col = 0;
    this.mirror = false;
    this.t = 0;
    this.playing = false;
    this.img = new Image();
    this.img.onload = () => this.draw(0);
    if (opts.image) this.load(opts.image);
  }

  load(src) {
    this.img.src = src;
  }

  setGrid(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.draw(this.t);
  }

  setPose(row, col) {
    this.row = row;
    this.col = col;
    this.draw(this.t);
  }

  setDirection(dir) {
    // dir: front, left, right, back
    // mapping: front=col 0, left=col 1, back=col 2, right=mirrored left
    this.direction = dir;
    if (dir === 'front') { this.col = 0; this.mirror = false; }
    if (dir === 'left')  { this.col = 1; this.mirror = false; }
    if (dir === 'back')  { this.col = 2; this.mirror = false; }
    if (dir === 'right') { this.col = 1; this.mirror = true; }
    this.draw(this.t);
  }

  setAction(action) {
    // action: attack, idle, hover, glide, flight, rest
    const map = { attack: 0, idle: 1, glide: 2, flight: 2, hover: 1, rest: 3 };
    if (action in map) this.row = map[action];
    this.draw(this.t);
  }

  setAnimation(name, speed = 1) {
    this.animation = name; // none, bob, hover, pulse, sway
    this.speed = speed;
  }

  _cell() {
    const cw = this.img.width / this.cols;
    const ch = this.img.height / this.rows;
    return {
      sx: this.col * cw,
      sy: this.row * ch,
      sw: cw,
      sh: ch
    };
  }

  draw(time = 0) {
    if (!this.img.complete || !this.img.width) return;
    const { sx, sy, sw, sh } = this._cell();
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;

    ctx.clearRect(0, 0, W, H);
    ctx.save();

    // animation offsets
    let dx = 0, dy = 0, scale = 1, rot = 0;
    const s = time * 0.003 * this.speed;
    if (this.animation === 'bob') dy = Math.sin(s * 2) * 6;
    if (this.animation === 'hover') dy = Math.sin(s * 2) * 14;
    if (this.animation === 'pulse') scale = 1 + Math.sin(s * 4) * 0.05;
    if (this.animation === 'sway') { rot = Math.sin(s * 2) * 0.06; dx = Math.sin(s * 2) * 10; }

    // fit cell into canvas
    const fit = Math.min(W / sw, H / sh) * 0.9 * scale;
    const dw = sw * fit, dh = sh * fit;
    ctx.translate(W/2 + dx, H/2 + dy);
    if (rot) ctx.rotate(rot);
    if (this.mirror) ctx.scale(-1, 1);

    ctx.drawImage(this.img, sx, sy, sw, sh, -dw/2, -dh/2, dw, dh);
    ctx.restore();
  }

  play() {
    if (this.playing) return;
    this.playing = true;
    const loop = (now) => {
      if (!this.playing) return;
      this.t = now;
      this.draw(now);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  stop() {
    this.playing = false;
  }
}

// Example:
// <canvas id="gameCanvas" width="512" height="512"></canvas>
// <script src="aetherion_animator_game.js"></script>
// <script>
//   const canvas = document.getElementById('gameCanvas');
//   const anim = new AetherionAnimator(canvas, { image: 'humanoid_spritesheet_cutout.png', cols: 3, rows: 4 });
//   anim.setAction('attack');
//   anim.setDirection('left');
//   anim.setAnimation('hover', 1.5);
//   anim.play();
// </script>

if (typeof module !== 'undefined') module.exports = AetherionAnimator;
