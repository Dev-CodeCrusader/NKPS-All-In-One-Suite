/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        // Noto Sans for English, Noto Sans Oriya for Odia, Noto Sans Devanagari for Hindi.
        sans: ['"Noto Sans"', '"Noto Sans Oriya"', '"Noto Sans Devanagari"', 'system-ui', 'sans-serif'],
      },
      colors: {
        brand: { 50: '#eef5fa', 100: '#d6e6f2', 600: '#14537f', 700: '#0f3d5e', 800: '#0b2f49' },
      },
    },
  },
  plugins: [],
};
