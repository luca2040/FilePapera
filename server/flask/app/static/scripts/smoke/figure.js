// What the smoke becomes when nobody touches the page: the "papera" of FilePapera.
// Red is the part of green smoke, green the part of purple smoke

const SMOKE_FIGURE_SIZE = 384;

function drawSmokeFigure() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SMOKE_FIGURE_SIZE;
  const context = canvas.getContext("2d");
  context.fillRect(0, 0, SMOKE_FIGURE_SIZE, SMOKE_FIGURE_SIZE);
  context.scale(SMOKE_FIGURE_SIZE / 100, SMOKE_FIGURE_SIZE / 100);
  context.filter = `blur(${SMOKE_FIGURE_SIZE / 160}px)`; // Where it's missing, it's only sharper
  context.lineCap = "round";

  const fill = (color, path) => {
    context.fillStyle = color;
    context.fill(new Path2D(path));
  };
  const line = (color, width, path) => {
    context.strokeStyle = color;
    context.lineWidth = width;
    context.stroke(new Path2D(path));
  };

  // Body with the tail, neck and head
  fill(
    "#f00",
    `M 24 26 C 24 17 31 12 38 12 C 47 12 52 19 51 28 C 50 36 45 40 46 47
     C 52 45 62 46 69 49 C 77 52 85 50 91 43 C 94 56 88 74 70 77
     C 58 79 44 79 35 74 C 24 68 24 56 30 47 C 34 41 33 38 29 36 C 26 34 24 31 24 26 Z`
  );
  // Beak, wing and water
  fill("#0f0", "M 27 20 C 21 21 16 25 11 27 C 8 28 8 31 11 32 C 17 34 23 34 29 32 Z");
  line("#000", 1.6, "M 25 22 C 25 26 26 30 29 33");
  line("#000", 4.4, "M 50 58 C 56 67 69 67 78 57");
  line("#0f0", 2.8, "M 50 58 C 56 67 69 67 78 57");
  line("#0f0", 1.6, "M 22 85 C 34 88 40 82 52 85 S 72 88 84 84");
  line("#0b0", 1.2, "M 38 91 C 46 93 52 89 60 91 S 68 92 72 91");
  // Eye
  context.fillStyle = "#000";
  context.beginPath();
  context.arc(36, 22, 2.6, 0, 2 * Math.PI);
  context.fill();

  return canvas;
}
