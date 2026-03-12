/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{ts,tsx,html}'],
  theme: {
    extend: {
      colors: {
        claude: {
          50: '#fdf7f0',
          100: '#f9e8d4',
          500: '#d97706',
          600: '#b45309',
          700: '#92400e',
        },
      },
    },
  },
  plugins: [],
};
