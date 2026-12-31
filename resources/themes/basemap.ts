import type { ColorTheme, ResolvedTheme } from "../lib/theme"

export type MapColors = {
  land: string
  ice: string
  park: string
  wood: string
  residential: string
  water: string
  border: string
  label: string
}

export const mapColors: Record<ColorTheme, Record<ResolvedTheme, MapColors>> = {
  aurora: {
    dark: {
      land: "#0a1012",
      ice: "#141a1c",
      park: "#0d1516",
      wood: "#0e1817",
      residential: "#050b0d",
      water: "#24393f",
      border: "#53666a",
      label: "#799599",
    },
    light: {
      land: "#eff4f5",
      ice: "#f6fbfc",
      park: "#e2ebe9",
      wood: "#d8e3df",
      residential: "#e6ebec",
      water: "#b6cdd1",
      border: "#a5b8bc",
      label: "#344649",
    },
  },
  moss: {
    dark: {
      land: "#0b110e",
      ice: "#151b18",
      park: "#0e1612",
      wood: "#0f1913",
      residential: "#060c09",
      water: "#293b34",
      border: "#56695d",
      label: "#819789",
    },
    light: {
      land: "#eff5f0",
      ice: "#f6fcf7",
      park: "#e2ece4",
      wood: "#d8e4da",
      residential: "#e6ece7",
      water: "#b9cec3",
      border: "#a5b8ab",
      label: "#304536",
    },
  },
  forge: {
    dark: {
      land: "#13100d",
      ice: "#1d1a17",
      park: "#161511",
      wood: "#171812",
      residential: "#0e0b08",
      water: "#3b332e",
      border: "#6b6058",
      label: "#998d82",
    },
    light: {
      land: "#f7f3ee",
      ice: "#fefaf5",
      park: "#eaeae2",
      wood: "#e0e2d8",
      residential: "#eeeae5",
      water: "#d3c6bb",
      border: "#b9aca1",
      label: "#473d35",
    },
  },
  night: {
    dark: {
      land: "#0e0e0e",
      ice: "#181818",
      park: "#121212",
      wood: "#141414",
      residential: "#090909",
      water: "#343434",
      border: "#616161",
      label: "#8b8b8b",
    },
    light: {
      land: "#f3f3f3",
      ice: "#fafafa",
      park: "#e8e8e8",
      wood: "#dedede",
      residential: "#eaeaea",
      water: "#c8c8c8",
      border: "#b3b3b3",
      label: "#383838",
    },
  },
  glacier: {
    dark: {
      land: "#0a1016",
      ice: "#141a20",
      park: "#0d151a",
      wood: "#0e181b",
      residential: "#050b11",
      water: "#283749",
      border: "#53677b",
      label: "#8296ac",
    },
    light: {
      land: "#eff4f8",
      ice: "#f6fbff",
      park: "#e2ebec",
      wood: "#d8e3e2",
      residential: "#e6ebef",
      water: "#b8cce0",
      border: "#a4b6c9",
      label: "#324357",
    },
  },
  dusk: {
    dark: {
      land: "#100f17",
      ice: "#1a1921",
      park: "#13141b",
      wood: "#14171c",
      residential: "#0b0a12",
      water: "#32344a",
      border: "#605f77",
      label: "#908eac",
    },
    light: {
      land: "#f2f2fa",
      ice: "#f9f9ff",
      park: "#e5e9ee",
      wood: "#dbe1e4",
      residential: "#e9e9f1",
      water: "#c5c6df",
      border: "#afaec4",
      label: "#3d3b54",
    },
  },
  lyng: {
    dark: {
      land: "#140e14",
      ice: "#1e181e",
      park: "#171318",
      wood: "#181619",
      residential: "#0f090f",
      water: "#3d303f",
      border: "#6c5a6b",
      label: "#a38aa0",
    },
    light: {
      land: "#f7f1f7",
      ice: "#fef8fe",
      park: "#eae8eb",
      wood: "#e0e0e1",
      residential: "#eee8ee",
      water: "#d6c2d3",
      border: "#bba8b9",
      label: "#493949",
    },
  },
  storm: {
    dark: {
      land: "#0d1013",
      ice: "#171a1d",
      park: "#101517",
      wood: "#111818",
      residential: "#080b0e",
      water: "#303842",
      border: "#5e656d",
      label: "#8b96a2",
    },
    light: {
      land: "#f1f3f6",
      ice: "#f8fafd",
      park: "#e4eaea",
      wood: "#dae2e0",
      residential: "#e8eaed",
      water: "#c0cad4",
      border: "#abb5bf",
      label: "#3b444c",
    },
  },
}
