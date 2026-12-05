export function drawChart(canvas, { samples, start, end, cursor, max, unit, color }) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  const margin = { left: 28, right: 6, top: 9, bottom: 7 };
  const bottom = height - margin.bottom;
  const right = width - margin.right;
  const x = (time) => margin.left + (time - start) / (end - start) * (right - margin.left);
  const y = (value) => bottom - Math.min(max, Math.max(0, value)) / max * (bottom - margin.top);
  context.font = "10px system-ui";
  context.textAlign = "right";
  context.textBaseline = "middle";
  for (const value of [max, max / 2, 0]) {
    context.strokeStyle = "#e4ebe5";
    context.beginPath();
    context.moveTo(margin.left, y(value));
    context.lineTo(right, y(value));
    context.stroke();
    context.fillStyle = "#58665e";
    context.fillText(value === max ? `${value} ${unit}` : String(value), margin.left - 4, y(value));
  }

  context.save();
  context.beginPath();
  context.rect(margin.left, margin.top - 3, right - margin.left, bottom - margin.top + 6);
  context.clip();
  function trace(through, opacity) {
    context.beginPath();
    let started = false;
    for (const [time, value] of samples) {
      if (time > through) break;
      if (!Number.isFinite(value)) { started = false; continue; }
      if (started) context.lineTo(x(time), y(value));
      else context.moveTo(x(time), y(value));
      started = true;
    }
    context.strokeStyle = color;
    context.globalAlpha = opacity;
    context.lineWidth = 2;
    context.lineJoin = "round";
    context.stroke();
  }
  trace(Infinity, 0.24);
  trace(cursor, 1);
  context.beginPath();
  context.strokeStyle = "#476453";
  context.setLineDash([3, 3]);
  context.lineWidth = 1;
  context.moveTo(x(cursor), margin.top);
  context.lineTo(x(cursor), bottom);
  context.stroke();
  context.restore();
}
