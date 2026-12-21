import type ExcelJS from "exceljs";

// Sets Cover Sheet Styles
export function SetCoverSheetStyle(sheet: ExcelJS.Worksheet, font: string) {
  // Merges
  const mergeCells: string[] = ["B2:C2", "B4:C4", "B8:C8", "B9:C9", "B11:C11", "B13:C13"];
  mergeCells.forEach((cell) => {
    sheet.mergeCells(cell);
  });

  // Fonts
  const fontCells: [number, number, boolean][] = [
    [2, 22, true],
    [4, 12, true],
    [6, 11, false],
    [8, 11, true],
    [9, 11, true],
    [11, 11, true],
  ];
  fontCells.forEach(([cellRow, cellSize, cellBold]) => {
    sheet.getRow(cellRow).font = { name: font, size: cellSize, bold: cellBold };
  });

  // Alignment
  sheet.getRow(2).alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  sheet.getRow(4).alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  sheet.getRow(6).alignment = { horizontal: "left", vertical: "top", wrapText: true };
  sheet.getRow(8).alignment = { horizontal: "center", vertical: "top", wrapText: true };
  sheet.getRow(9).alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  sheet.getRow(11).alignment = { horizontal: "center", vertical: "middle", wrapText: true };

  // Height
  const heightCells: [number, number][] = [
    [1, 38],
    [2, 130],
    [3, 5.25],
    [4, 78],
    [5, 11.25],
    [6, 80.25],
    [7, 11.25],
    [8, 11.25],
    [9, 90.75],
    [10, 11.25],
    [11, 81.75],
    [12, 9],
    [13, 45.75],
    [14, 9],
  ];
  heightCells.forEach(([cellK, cellV]) => {
    sheet.getRow(cellK).height = cellV;
  });

  // Width
  const widthCells: [number, number][] = [
    [1, 6],
    [2, 44],
    [3, 44],
    [4, 6],
  ];
  widthCells.forEach(([cellK, cellV]) => {
    sheet.getColumn(cellK).width = cellV;
  });

  // Borders (theres no elegant way to condense this)
  sheet.getCell("B2").border = {
    bottom: { style: "thin" },
    top: { style: "medium" },
    right: { style: "medium" },
    left: { style: "medium" },
  };
  sheet.getCell("B4").border = {
    bottom: { style: "thin" },
    top: { style: "thin" },
    right: { style: "medium" },
    left: { style: "medium" },
  };
  sheet.getCell("B6").border = {
    bottom: { style: "thin" },
    top: { style: "thin" },
    right: { style: "thin" },
    left: { style: "medium" },
  };
  sheet.getCell("C6").border = {
    bottom: { style: "thin" },
    top: { style: "thin" },
    right: { style: "medium" },
  };
  sheet.getCell("B13").border = {
    bottom: { style: "medium" },
    right: { style: "medium" },
    left: { style: "medium" },
  };
  sheet.getCell("B8").border = {
    top: { style: "thin" },
    right: { style: "medium" },
    left: { style: "medium" },
  };
  sheet.getCell("B9").border = { right: { style: "medium" }, left: { style: "medium" } };
  sheet.getCell("B11").border = { right: { style: "medium" }, left: { style: "medium" } };
  sheet.getCell("B3").border = { left: { style: "medium" } };
  sheet.getCell("B5").border = { left: { style: "medium" } };
  sheet.getCell("B7").border = { left: { style: "medium" } };
  sheet.getCell("B10").border = { left: { style: "medium" } };
  sheet.getCell("B12").border = { left: { style: "medium" } };
  sheet.getCell("C3").border = { right: { style: "medium" } };
  sheet.getCell("C5").border = { right: { style: "medium" } };
  sheet.getCell("C7").border = { right: { style: "medium" } };
  sheet.getCell("C10").border = { right: { style: "medium" } };
  sheet.getCell("C12").border = { right: { style: "medium" } };
}
