// Colour themes built into Margin, so they work on every computer, Bear or not. They are complete (no "base
// theme") and in Bear's theme format like any other. "Things" and "Things Dark" follow the Obsidian theme "Things"
// by Colin Eckert (MIT licence), itself after the Things 3 app: a white page, a soft grey-blue sidebar, a calm blue
// accent, green tags and yellow highlights; and in dark, the neutral greys of Things 3 itself. Page, sidebar and
// selected sidebar row are read off the Things 3 app: light #FFFFFF, #F8F9FB, #DFE0E5; dark #262627, #272728, #3B3B3E. The dark text is too: #FFFFFF on the page, #D9D9D9 for the names in the sidebar. Headings take one colour per level from
// the same cool family (deep blue, blue, steel blue, teal, slate), lightened for the dark page;
// bold text is a warm amber and italic a soft violet, set apart from the blue links; bullets and list numbers take
// the accent blue, like the checkboxes. They are Margin's default themes.
import type { ColorTheme } from './themes'

const THINGS_LIGHT = {
  meta: { description: 'After the Obsidian theme “Things” (light): a white page, a soft sidebar, a blue accent and green tags.' },
  base: {
    'background color': '#FFFFFF',
    'background secondary color': '#F8F9FB',
    'text color': '#222222',
    'text secondary color': '#555E68',
    'accent color': '#4C8CE6',
    'stroke color': '#EBEDF0',
  },
  editor: {
    'background color': '$base.background color',
    'text color': '$base.text color',
    'text light color': '#A2AAB3',
    'accent color': '$base.accent color',
    'link color': '#4C8CE6',
    'list marker color': '#4C8CE6',
    'cursor color': '#4C8CE6',
    'selection color': 'rgba(76, 140, 230, 0.25)',
    headers: {
      'h1 color': '#24478F',
      'h2 color': '#2F66C4',
      'h3 color': '#2A7DA6',
      'h4 color': '#1F8273',
      'h5 color': '#56658A',
    },
    'bold color': '#B45309',
    'italic color': '#6B5B95',
    tag: { 'background color': '#BDE1D3', 'text color': '#1D694B' },
    task: { 'check color': '#4C8CE6' },
    highlighter: { default: { 'background color': 'rgba(255, 208, 0, 0.4)', 'text color': '#222222' } },
    code: {
      'background color': '#F0F2F5',
      'text color': '#383A42',
      'border color': '#EBEDF0',
      'syntax highlight': {
        comment: '#A0A1A7',
        keyword: '#A626A4',
        string: '#4EA24C',
        number: '#986800',
        function: '#3D74F6',
        entity: '#C18401',
        variable: '#E75545',
      },
    },
  },
  sidebar: {
    'background color': '#F8F9FB',
    'text color': '#222222',
    'icon color': '#707070',
    'background secondary color': '#DFE0E5',
    'selected icon color': '#4C8CE6',
    'stroke color': '#EBEDF0',
  },
}

const THINGS_DARK = {
  meta: { description: 'After the Obsidian theme “Things” (dark): a dark grey page and sidebar as in Things 3, a light blue accent and green tags.' },
  base: {
    'background color': '#262627',
    'background secondary color': '#2E2E30',
    // Read off the Things 3 app in dark: its to-dos are pure white on the page.
    'text color': '#FFFFFF',
    'text secondary color': '#BEC6CF',
    'accent color': '#79A9EC',
    'stroke color': '#38383A',
  },
  editor: {
    'background color': '$base.background color',
    'text color': '$base.text color',
    'text light color': '#8A8A8E',
    'accent color': '$base.accent color',
    'link color': '#79A9EC',
    'list marker color': '#79A9EC',
    'cursor color': '#79A9EC',
    'selection color': 'rgba(121, 169, 236, 0.25)',
    headers: {
      'h1 color': '#A7C6F8',
      'h2 color': '#79A9EC',
      'h3 color': '#6BB8D6',
      'h4 color': '#6CC2AE',
      'h5 color': '#A3AFC4',
    },
    'bold color': '#F2B866',
    'italic color': '#B9A9E0',
    tag: { 'background color': '#1D694B', 'text color': '#FFFFFF' },
    task: { 'check color': '#79A9EC' },
    highlighter: { default: { 'background color': 'rgba(255, 208, 0, 0.4)', 'text color': '#FFFFFF' } },
    code: {
      'background color': '#2E2E30',
      'text color': '#ABB2BF',
      'border color': '#38383A',
      'syntax highlight': {
        comment: '#5C6370',
        keyword: '#C678DD',
        string: '#98C379',
        number: '#D19A66',
        function: '#61AFEF',
        entity: '#E5C07B',
        variable: '#E06C75',
      },
    },
  },
  sidebar: {
    'background color': '#272728',
    // The names in Things 3's sidebar measure #D9D9D9. Margin draws the sidebar's rows a step under this colour
    // (85% of it over the sidebar's background, themeVars), so this is the value that comes out as #D9D9D9 there.
    'text color': '#F8F8F8',
    'icon color': '#999999',
    'background secondary color': '#3B3B3E',
    'selected icon color': '#79A9EC',
    'stroke color': '#313133',
  },
}

export const BUILT_IN_THEMES: ColorTheme[] = [
  { name: 'Things', theme: THINGS_LIGHT },
  { name: 'Things Dark', theme: THINGS_DARK },
]

export const isBuiltInTheme = (name: string) => BUILT_IN_THEMES.some((t) => t.name === name)

/** The notes folder's themes with the built-in ones added; a theme of the same name in the folder wins. */
export const withBuiltInThemes = (themes: ColorTheme[]): ColorTheme[] => [...themes, ...BUILT_IN_THEMES.filter((b) => !themes.some((t) => t.name === b.name))]
