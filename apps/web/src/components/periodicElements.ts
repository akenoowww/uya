export interface PeriodicElement {
  readonly atomicNumber: number;
  readonly symbol: string;
  readonly name: string;
  readonly group?: number;
  readonly period: number;
  readonly column: number;
  readonly row: number;
  readonly aliases?: readonly string[];
}

type ElementEntry = readonly [
  atomicNumber: number,
  symbol: string,
  name: string,
  period: number,
  column: number,
  options?: { row?: number; aliases?: readonly string[] },
];

// IUPAC's May 2022 table places the lanthanoids and actinoids below columns 4–18.
// https://iupac.org/what-we-do/periodic-table-of-elements/
const entries: readonly ElementEntry[] = [
  [1, "H", "Hydrogen", 1, 1],
  [2, "He", "Helium", 1, 18],

  [3, "Li", "Lithium", 2, 1],
  [4, "Be", "Beryllium", 2, 2],
  [5, "B", "Boron", 2, 13],
  [6, "C", "Carbon", 2, 14],
  [7, "N", "Nitrogen", 2, 15],
  [8, "O", "Oxygen", 2, 16],
  [9, "F", "Fluorine", 2, 17],
  [10, "Ne", "Neon", 2, 18],

  [11, "Na", "Sodium", 3, 1],
  [12, "Mg", "Magnesium", 3, 2],
  [13, "Al", "Aluminium", 3, 13, { aliases: ["Aluminum"] }],
  [14, "Si", "Silicon", 3, 14],
  [15, "P", "Phosphorus", 3, 15],
  [16, "S", "Sulfur", 3, 16],
  [17, "Cl", "Chlorine", 3, 17],
  [18, "Ar", "Argon", 3, 18],

  [19, "K", "Potassium", 4, 1],
  [20, "Ca", "Calcium", 4, 2],
  [21, "Sc", "Scandium", 4, 3],
  [22, "Ti", "Titanium", 4, 4],
  [23, "V", "Vanadium", 4, 5],
  [24, "Cr", "Chromium", 4, 6],
  [25, "Mn", "Manganese", 4, 7],
  [26, "Fe", "Iron", 4, 8],
  [27, "Co", "Cobalt", 4, 9],
  [28, "Ni", "Nickel", 4, 10],
  [29, "Cu", "Copper", 4, 11],
  [30, "Zn", "Zinc", 4, 12],
  [31, "Ga", "Gallium", 4, 13],
  [32, "Ge", "Germanium", 4, 14],
  [33, "As", "Arsenic", 4, 15],
  [34, "Se", "Selenium", 4, 16],
  [35, "Br", "Bromine", 4, 17],
  [36, "Kr", "Krypton", 4, 18],

  [37, "Rb", "Rubidium", 5, 1],
  [38, "Sr", "Strontium", 5, 2],
  [39, "Y", "Yttrium", 5, 3],
  [40, "Zr", "Zirconium", 5, 4],
  [41, "Nb", "Niobium", 5, 5],
  [42, "Mo", "Molybdenum", 5, 6],
  [43, "Tc", "Technetium", 5, 7],
  [44, "Ru", "Ruthenium", 5, 8],
  [45, "Rh", "Rhodium", 5, 9],
  [46, "Pd", "Palladium", 5, 10],
  [47, "Ag", "Silver", 5, 11],
  [48, "Cd", "Cadmium", 5, 12],
  [49, "In", "Indium", 5, 13],
  [50, "Sn", "Tin", 5, 14],
  [51, "Sb", "Antimony", 5, 15],
  [52, "Te", "Tellurium", 5, 16],
  [53, "I", "Iodine", 5, 17],
  [54, "Xe", "Xenon", 5, 18],

  [55, "Cs", "Caesium", 6, 1, { aliases: ["Cesium"] }],
  [56, "Ba", "Barium", 6, 2],
  [57, "La", "Lanthanum", 6, 4, { row: 9 }],
  [58, "Ce", "Cerium", 6, 5, { row: 9 }],
  [59, "Pr", "Praseodymium", 6, 6, { row: 9 }],
  [60, "Nd", "Neodymium", 6, 7, { row: 9 }],
  [61, "Pm", "Promethium", 6, 8, { row: 9 }],
  [62, "Sm", "Samarium", 6, 9, { row: 9 }],
  [63, "Eu", "Europium", 6, 10, { row: 9 }],
  [64, "Gd", "Gadolinium", 6, 11, { row: 9 }],
  [65, "Tb", "Terbium", 6, 12, { row: 9 }],
  [66, "Dy", "Dysprosium", 6, 13, { row: 9 }],
  [67, "Ho", "Holmium", 6, 14, { row: 9 }],
  [68, "Er", "Erbium", 6, 15, { row: 9 }],
  [69, "Tm", "Thulium", 6, 16, { row: 9 }],
  [70, "Yb", "Ytterbium", 6, 17, { row: 9 }],
  [71, "Lu", "Lutetium", 6, 18, { row: 9 }],
  [72, "Hf", "Hafnium", 6, 4],
  [73, "Ta", "Tantalum", 6, 5],
  [74, "W", "Tungsten", 6, 6],
  [75, "Re", "Rhenium", 6, 7],
  [76, "Os", "Osmium", 6, 8],
  [77, "Ir", "Iridium", 6, 9],
  [78, "Pt", "Platinum", 6, 10],
  [79, "Au", "Gold", 6, 11],
  [80, "Hg", "Mercury", 6, 12],
  [81, "Tl", "Thallium", 6, 13],
  [82, "Pb", "Lead", 6, 14],
  [83, "Bi", "Bismuth", 6, 15],
  [84, "Po", "Polonium", 6, 16],
  [85, "At", "Astatine", 6, 17],
  [86, "Rn", "Radon", 6, 18],

  [87, "Fr", "Francium", 7, 1],
  [88, "Ra", "Radium", 7, 2],
  [89, "Ac", "Actinium", 7, 4, { row: 10 }],
  [90, "Th", "Thorium", 7, 5, { row: 10 }],
  [91, "Pa", "Protactinium", 7, 6, { row: 10 }],
  [92, "U", "Uranium", 7, 7, { row: 10 }],
  [93, "Np", "Neptunium", 7, 8, { row: 10 }],
  [94, "Pu", "Plutonium", 7, 9, { row: 10 }],
  [95, "Am", "Americium", 7, 10, { row: 10 }],
  [96, "Cm", "Curium", 7, 11, { row: 10 }],
  [97, "Bk", "Berkelium", 7, 12, { row: 10 }],
  [98, "Cf", "Californium", 7, 13, { row: 10 }],
  [99, "Es", "Einsteinium", 7, 14, { row: 10 }],
  [100, "Fm", "Fermium", 7, 15, { row: 10 }],
  [101, "Md", "Mendelevium", 7, 16, { row: 10 }],
  [102, "No", "Nobelium", 7, 17, { row: 10 }],
  [103, "Lr", "Lawrencium", 7, 18, { row: 10 }],
  [104, "Rf", "Rutherfordium", 7, 4],
  [105, "Db", "Dubnium", 7, 5],
  [106, "Sg", "Seaborgium", 7, 6],
  [107, "Bh", "Bohrium", 7, 7],
  [108, "Hs", "Hassium", 7, 8],
  [109, "Mt", "Meitnerium", 7, 9],
  [110, "Ds", "Darmstadtium", 7, 10],
  [111, "Rg", "Roentgenium", 7, 11],
  [112, "Cn", "Copernicium", 7, 12],
  [113, "Nh", "Nihonium", 7, 13],
  [114, "Fl", "Flerovium", 7, 14],
  [115, "Mc", "Moscovium", 7, 15],
  [116, "Lv", "Livermorium", 7, 16],
  [117, "Ts", "Tennessine", 7, 17],
  [118, "Og", "Oganesson", 7, 18],
];

export const PERIODIC_ELEMENTS: readonly PeriodicElement[] = entries.map(
  ([atomicNumber, symbol, name, period, column, options]) => {
    const row = options?.row ?? period;
    return {
      atomicNumber,
      symbol,
      name,
      group: row === period ? column : undefined,
      period,
      column,
      row,
      aliases: options?.aliases,
    };
  },
);

const elementsByName = new Map(
  PERIODIC_ELEMENTS.flatMap((element) =>
    [element.name, ...(element.aliases ?? [])].map(
      (name) => [name.toLowerCase(), element] as const,
    ),
  ),
);

export function getPeriodicElementByName(name: string): PeriodicElement | undefined {
  return elementsByName.get(name.toLowerCase());
}
