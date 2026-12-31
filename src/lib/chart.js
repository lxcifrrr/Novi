/** album chart image (n x n grid of covers) */
const { canvasLib, FONT } = require('./rankcard');
const { cover, pool } = require('./lastfm');

const TILE = 300;

exports.renderChart = async (albums, size) => {
  const { createCanvas, loadImage } = canvasLib();
  const W = size * TILE;
  const canvas = createCanvas(W, W);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#100b26';
  ctx.fillRect(0, 0, W, W);

  const urls = await pool(albums, 5, (a) => a.image ?? cover(a.artist, a.name));
  const imgs = await pool(urls, 5, async (u) => {
    if (!u) return null;
    const res = await fetch(u, { signal: AbortSignal.timeout(6000) });
    return loadImage(Buffer.from(await res.arrayBuffer()));
  });

  albums.forEach((a, n) => {
    const x = (n % size) * TILE, y = Math.floor(n / size) * TILE;
    if (imgs[n]) ctx.drawImage(imgs[n], x, y, TILE, TILE);
    else {
      const g = ctx.createLinearGradient(x, y, x + TILE, y + TILE);
      g.addColorStop(0, '#2a1f66'); g.addColorStop(1, '#5b3aa8');
      ctx.fillStyle = g; ctx.fillRect(x, y, TILE, TILE);
    }
    // caption
    const fade = ctx.createLinearGradient(0, y + TILE - 80, 0, y + TILE);
    fade.addColorStop(0, 'rgba(8,6,24,0)'); fade.addColorStop(1, 'rgba(8,6,24,0.85)');
    ctx.fillStyle = fade; ctx.fillRect(x, y + TILE - 80, TILE, 80);
    ctx.fillStyle = '#fff';
    ctx.font = `bold 17px "${FONT} Bold", sans-serif`;
    const fit = (t, max) => { let s = t; while (s.length > 1 && ctx.measureText(s).width > max) s = s.slice(0, -1); return s === t ? s : s + '…'; };
    ctx.fillText(fit(a.name, TILE - 20), x + 10, y + TILE - 34);
    ctx.font = `15px "${FONT}", sans-serif`;
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.fillText(fit(`${a.artist} · ${a.plays} plays`, TILE - 20), x + 10, y + TILE - 12);
  });
  return canvas.toBuffer('image/png');
};
