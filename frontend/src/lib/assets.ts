// Where the images live (the font is linked in index.html and global.css).
export const ASSETS = 'https://assets.uberdesigner.ai/melune'

export const asset = (file: string) => `${ASSETS}/${file}`

// Our own mark (public/logo.svg), served from the site root so both pages share it.
export const LOGO = '/logo.svg'
