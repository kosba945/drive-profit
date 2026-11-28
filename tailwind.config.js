/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Cairo"', '"Tajawal"', 'system-ui', '-apple-system', 'sans-serif'],
      },
      colors: {
        navy: {
          50: '#eef2f9',
          100: '#d7e0f0',
          200: '#b3c4e2',
          300: '#859fce',
          400: '#5a7ab7',
          500: '#3a5998',
          600: '#29437b',
          700: '#1d3260',
          800: '#132245',
          900: '#0b152c',
          950: '#070e1f',
        },
        profit: {
          DEFAULT: '#10b981',
          light: '#34d399',
          dark: '#059669',
        },
        loss: {
          DEFAULT: '#ef4444',
          light: '#f87171',
          dark: '#dc2626',
        },
        warn: {
          DEFAULT: '#f59e0b',
          light: '#fbbf24',
          dark: '#d97706',
        },
      },
      boxShadow: {
        card: '0 1px 3px 0 rgba(7, 14, 31, 0.08), 0 1px 2px -1px rgba(7, 14, 31, 0.06)',
        'card-dark': '0 4px 20px -2px rgba(0, 0, 0, 0.45)',
      },
    },
  },
  plugins: [],
};
