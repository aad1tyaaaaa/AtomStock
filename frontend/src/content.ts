// Every word on the page. BRAND is the product name; WORD is the lowercase name lit in the hero (drawn into the
// shader) and written in the footer wordmark (Wordmark.tsx, live SVG text, so it follows WORD automatically).
export const BRAND = 'ATOMQUEST'
export const WORD = 'atomquest'

export const intro = ['ship', 'every', 'order']
export const journeyLabel = 'Ship every order. Run a calmer brand.'
export const heroLine = 'The AI-native ERP for e-commerce and D2C brands.'
export const portal = {
  left: ['Know your stock.', 'Sync every channel and', 'see your margins live.'],
  title: ['your business,', 'brought to light.'],
  right: ['Turn daily orders', 'into smarter buying', 'and healthier margins.'],
}
export const scrollNote = 'Scroll to look inside'

export const nav = [
  { label: 'About', href: '#app' },
  { label: 'How it works', href: '#features' },
]
export const signIn = { label: 'Sign in', href: '/console/login' }
export const getApp = { label: 'Start free ↗', href: '/console/signup' }

// Closing call to action at the end of the white section: the way from the site into the product.
export const cta = {
  title: ['ready when', 'your brand is.'],
  body: 'Create a workspace in under a minute: add your products and warehouses, connect Shopify, and let ATOMQUEST tell you what to reorder.',
  primary: { label: 'Create your workspace', href: '/console/signup' },
  secondary: signIn,
}

export const sectionLabel = `The ${BRAND} platform`
export const aboutTitle = ['one source of truth.', 'a calmer business.']
export const features = [
  {
    title: 'See every unit',
    body: `Stock across every warehouse, 3PL and channel in one live view. ${BRAND} keeps an immutable ledger of every unit received, sold, returned or adjusted, so on-hand, reserved and available always add up, and overselling becomes a thing of the past.`,
  },
  {
    title: 'Every order, one flow',
    body: 'Orders from Shopify, marketplaces and your own website land in one queue the moment they are placed. Stock is reserved instantly, fulfilment, cancellations and returns update inventory automatically, and support always knows where an order stands.',
  },
  {
    title: 'Buy before you run out',
    body: 'AI forecasts demand for every SKU from your own sales history and tells you what to reorder, how much and when, based on supplier lead times. Raise purchase orders in a click and receive them straight into the right warehouse.',
  },
  {
    title: 'Ask your business',
    body: `Revenue, order volume, inventory value and low-stock alerts on one dashboard. Or just ask ${BRAND} in plain English, from which products will stock out next week to what drove last month's sales, and get answers grounded in your own data.`,
  },
]

export const footer = {
  left: ['Fewer stockouts.', 'Healthier margins.'],
  right: [`© 2026 ${BRAND}`, 'All rights reserved'],
}
