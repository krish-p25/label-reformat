# Laced Shipping Manifest Formatter

This project processes shipping manifest PDFs from the `to_format` folder and creates two combined output files:

- `combined_descriptions.pdf`
  Contains page 1 from each manifest for standard printer output.
- `combined_labels_rotated.pdf`
  Contains page 2 from each manifest, rotated/cropped to fit a 4" x 6" thermal label printer.

## Requirements

- Node.js
- npm

## Installation

1. Open a terminal in the project root.
2. Install dependencies:

```powershell
npm install
```

## Folder Structure

Place the source shipping manifest PDFs in:

```text
to_format/
```

Each source PDF is expected to have:

1. Page 1: item description
2. Page 2: shipping label

## Usage

Run the formatter with:

```powershell
npm run format
```

## Output Files

After running the script, the following files are created in the project root:

- `combined_descriptions.pdf`
- `combined_labels_rotated.pdf`

## How It Works

- Scans all PDFs in `to_format`
- Combines all first pages into one PDF
- Rotates and crops all second pages
- Detects the actual label area from rendered page contents
- Combines all processed labels into one 4" x 6" PDF

## Notes

- Input files are processed in filename order.
- The label output is tuned for the current manifest layout in your sample PDFs.
- If the source PDF layout changes, the crop tuning in `format.js` may need adjusting.
