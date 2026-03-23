const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { createCanvas } = require('@napi-rs/canvas');
const { PDFDocument, degrees } = require('pdf-lib');

const THERMAL_LABEL_WIDTH = 4 * 72;
const THERMAL_LABEL_HEIGHT = 6 * 72;
const RENDER_SCALE = 2;
const DARK_PIXEL_THRESHOLD = 235;
const BLOCK_SIZE = 8;
const BLOCK_FILL_RATIO = 0.08;
const LEFT_PADDING = 48;
const RIGHT_PADDING = -44;
const TOP_PADDING = 0;
const BOTTOM_PADDING = 0;

let pdfJsModulePromise;

function getPdfFiles(inputFolder) {
  return fs
    .readdirSync(inputFolder)
    .filter((file) => file.toLowerCase().endsWith('.pdf'))
    .sort((a, b) => a.localeCompare(b))
    .map((file) => path.join(inputFolder, file));
}

async function appendDescriptionPage(sourcePdf, targetPdf) {
  const [page] = await targetPdf.copyPages(sourcePdf, [0]);
  targetPdf.addPage(page);
}

async function getPdfJs() {
  if (!pdfJsModulePromise) {
    const pdfJsPath = path.join(
      __dirname,
      'node_modules',
      'pdfjs-dist',
      'legacy',
      'build',
      'pdf.mjs'
    );
    pdfJsModulePromise = import(pathToFileURL(pdfJsPath).href);
  }

  return pdfJsModulePromise;
}

function findLargestDenseComponent(imageData, width, height) {
  const blockWidth = Math.ceil(width / BLOCK_SIZE);
  const blockHeight = Math.ceil(height / BLOCK_SIZE);
  const grid = Array.from({ length: blockHeight }, () => new Array(blockWidth).fill(0));

  for (let by = 0; by < blockHeight; by += 1) {
    for (let bx = 0; bx < blockWidth; bx += 1) {
      let darkPixels = 0;
      let totalPixels = 0;

      for (let y = by * BLOCK_SIZE; y < Math.min((by + 1) * BLOCK_SIZE, height); y += 1) {
        for (let x = bx * BLOCK_SIZE; x < Math.min((bx + 1) * BLOCK_SIZE, width); x += 1) {
          const index = (y * width + x) * 4;
          const red = imageData[index];
          const green = imageData[index + 1];
          const blue = imageData[index + 2];
          totalPixels += 1;

          if (
            red < DARK_PIXEL_THRESHOLD ||
            green < DARK_PIXEL_THRESHOLD ||
            blue < DARK_PIXEL_THRESHOLD
          ) {
            darkPixels += 1;
          }
        }
      }

      grid[by][bx] = darkPixels / totalPixels >= BLOCK_FILL_RATIO ? 1 : 0;
    }
  }

  const visited = Array.from({ length: blockHeight }, () => new Array(blockWidth).fill(false));
  const directions = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  let largest = null;

  for (let y = 0; y < blockHeight; y += 1) {
    for (let x = 0; x < blockWidth; x += 1) {
      if (!grid[y][x] || visited[y][x]) {
        continue;
      }

      const queue = [[x, y]];
      visited[y][x] = true;
      let area = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;

      while (queue.length > 0) {
        const [currentX, currentY] = queue.pop();
        area += 1;
        minX = Math.min(minX, currentX);
        maxX = Math.max(maxX, currentX);
        minY = Math.min(minY, currentY);
        maxY = Math.max(maxY, currentY);

        for (const [dx, dy] of directions) {
          const nextX = currentX + dx;
          const nextY = currentY + dy;

          if (
            nextX >= 0 &&
            nextY >= 0 &&
            nextX < blockWidth &&
            nextY < blockHeight &&
            grid[nextY][nextX] &&
            !visited[nextY][nextX]
          ) {
            visited[nextY][nextX] = true;
            queue.push([nextX, nextY]);
          }
        }
      }

      if (!largest || area > largest.area) {
        largest = { area, minX, maxX, minY, maxY };
      }
    }
  }

  if (!largest) {
    throw new Error('Unable to detect a label region on the rotated page.');
  }

  return {
    x: largest.minX * BLOCK_SIZE,
    y: largest.minY * BLOCK_SIZE,
    width: Math.min(width, (largest.maxX + 1) * BLOCK_SIZE) - largest.minX * BLOCK_SIZE,
    height: Math.min(height, (largest.maxY + 1) * BLOCK_SIZE) - largest.minY * BLOCK_SIZE,
  };
}

async function detectLabelBounds(sourceBytes) {
  const pdfJs = await getPdfJs();
  const standardFontDataUrl = pathToFileURL(
    path.join(__dirname, 'node_modules', 'pdfjs-dist', 'standard_fonts') + path.sep
  ).href;
  const loadingTask = pdfJs.getDocument({
    data: new Uint8Array(sourceBytes),
    standardFontDataUrl,
    useSystemFonts: true,
    isEvalSupported: false,
    disableWorker: true,
  });
  const pdf = await loadingTask.promise;
  const page = await pdf.getPage(2);
  const viewport = page.getViewport({ scale: RENDER_SCALE, rotation: 270 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext('2d');

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;

  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const bounds = findLargestDenseComponent(data, canvas.width, canvas.height);

  return {
    x: bounds.x / RENDER_SCALE,
    y: bounds.y / RENDER_SCALE,
    width: bounds.width / RENDER_SCALE,
    height: bounds.height / RENDER_SCALE,
    rotatedWidth: viewport.width / RENDER_SCALE,
    rotatedHeight: viewport.height / RENDER_SCALE,
  };
}

async function appendRotatedLabelPage(sourcePdf, sourceBytes, targetPdf) {
  const [embeddedLabel] = await targetPdf.embedPdf(sourceBytes, [1]);
  const { width, height } = embeddedLabel;
  const detectedBounds = await detectLabelBounds(sourceBytes);
  const adjustedCropX = Math.max(0, detectedBounds.x - LEFT_PADDING);
  const cropY = Math.max(0, detectedBounds.y - BOTTOM_PADDING);
  const cropWidth = Math.min(
    detectedBounds.rotatedWidth - adjustedCropX,
    detectedBounds.width + LEFT_PADDING + RIGHT_PADDING
  );
  const cropHeight = Math.min(
    detectedBounds.rotatedHeight - cropY,
    detectedBounds.height + TOP_PADDING + BOTTOM_PADDING
  );
  const outputPage = targetPdf.addPage([THERMAL_LABEL_WIDTH, THERMAL_LABEL_HEIGHT]);
  const scale = Math.min(
    THERMAL_LABEL_WIDTH / cropWidth,
    THERMAL_LABEL_HEIGHT / cropHeight
  );
  const xOffset = (THERMAL_LABEL_WIDTH - cropWidth * scale) / 2;
  const yOffset = (THERMAL_LABEL_HEIGHT - cropHeight * scale) / 2;

  outputPage.drawPage(embeddedLabel, {
    x: xOffset - adjustedCropX * scale,
    y: yOffset + width * scale - cropY * scale,
    width: width * scale,
    height: height * scale,
    rotate: degrees(270),
  });
}

async function processManifest(inputPath, descriptionsPdf, labelsPdf) {
  const fileName = path.basename(inputPath);
  const sourceBytes = fs.readFileSync(inputPath);
  const sourcePdf = await PDFDocument.load(sourceBytes);
  const pageCount = sourcePdf.getPageCount();

  if (pageCount < 2) {
    throw new Error(`${fileName} has ${pageCount} page(s); expected at least 2.`);
  }

  console.log(`Processing ${fileName}`);
  await appendDescriptionPage(sourcePdf, descriptionsPdf);
  await appendRotatedLabelPage(sourcePdf, sourceBytes, labelsPdf);
}

async function processAllPdfs(inputFolder, descriptionsOutputPath, labelsOutputPath) {
  const pdfFiles = getPdfFiles(inputFolder);

  if (pdfFiles.length === 0) {
    throw new Error(`No PDF files found in ${inputFolder}`);
  }

  const descriptionsPdf = await PDFDocument.create();
  const labelsPdf = await PDFDocument.create();

  for (const pdfFile of pdfFiles) {
    await processManifest(pdfFile, descriptionsPdf, labelsPdf);
  }

  fs.writeFileSync(descriptionsOutputPath, await descriptionsPdf.save());
  fs.writeFileSync(labelsOutputPath, await labelsPdf.save());

  return {
    descriptionsOutputPath,
    labelsOutputPath,
    count: pdfFiles.length,
  };
}

async function main() {
  const [inputFolderArg, descriptionsOutputArg, labelsOutputArg] = process.argv.slice(2);
  const inputFolder = inputFolderArg || path.join(__dirname, 'to_format');
  const descriptionsOutputPath =
    descriptionsOutputArg || path.join(__dirname, 'combined_descriptions.pdf');
  const labelsOutputPath =
    labelsOutputArg || path.join(__dirname, 'combined_labels_rotated.pdf');

  if (!fs.existsSync(inputFolder)) {
    throw new Error(`Input folder not found: ${inputFolder}`);
  }

  if (!fs.statSync(inputFolder).isDirectory()) {
    throw new Error(`Input path is not a directory: ${inputFolder}`);
  }

  const result = await processAllPdfs(
    inputFolder,
    descriptionsOutputPath,
    labelsOutputPath
  );

  console.log(`Created ${result.count} description page(s): ${result.descriptionsOutputPath}`);
  console.log(`Created ${result.count} rotated label page(s): ${result.labelsOutputPath}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = {
  processAllPdfs,
};
