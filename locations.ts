// Fixed list the location field searches. The stored value is the code.
export interface Location {
  code: string;
  city: string;
  country: string;
}

export const LOCATIONS: readonly Location[] = [
  { code: "LIS", city: "Lisbon", country: "Portugal" },
  { code: "NYC", city: "New York", country: "United States" },
  { code: "LON", city: "London", country: "United Kingdom" },
  { code: "PAR", city: "Paris", country: "France" },
  { code: "TYO", city: "Tokyo", country: "Japan" },
  { code: "SYD", city: "Sydney", country: "Australia" },
  { code: "BER", city: "Berlin", country: "Germany" },
  { code: "DXB", city: "Dubai", country: "United Arab Emirates" },
  { code: "SFO", city: "San Francisco", country: "United States" },
  { code: "BLR", city: "Bengaluru", country: "India" },
  { code: "DEL", city: "Delhi", country: "India" },
  { code: "BOM", city: "Mumbai", country: "India" },
  { code: "SIN", city: "Singapore", country: "Singapore" },
  { code: "AMS", city: "Amsterdam", country: "Netherlands" },
  { code: "ROM", city: "Rome", country: "Italy" },
  { code: "MAD", city: "Madrid", country: "Spain" },
  { code: "CHI", city: "Chicago", country: "United States" },
  { code: "YYZ", city: "Toronto", country: "Canada" },
  { code: "MEX", city: "Mexico City", country: "Mexico" },
  { code: "CPT", city: "Cape Town", country: "South Africa" },
];

const LIMIT = 8;

export function locationByCode(code: string): Location | undefined {
  return LOCATIONS.find((item) => item.code === code);
}

export function locationLabel(code: string): string {
  const found = locationByCode(code);
  return found ? `${found.city}, ${found.country} (${found.code})` : code;
}

// A blank query returns the first locations. Otherwise match city, country, or code.
export function searchLocations(query: string): Location[] {
  const needle = query.trim().toLowerCase();
  const source = needle
    ? LOCATIONS.filter(
        (item) =>
          item.city.toLowerCase().includes(needle) ||
          item.country.toLowerCase().includes(needle) ||
          item.code.toLowerCase().includes(needle),
      )
    : LOCATIONS;
  return source.slice(0, LIMIT);
}
