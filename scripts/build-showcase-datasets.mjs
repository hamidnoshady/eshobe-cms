/**
 * Builds the versioned showcase datasets under `showcase-datasets/<key>/v<N>/`.
 *
 * The runtime never reads this script; it reads the committed JSON and media. Run
 * `node scripts/build-showcase-datasets.mjs` after changing content, then bump the
 * dataset version (a published revision is immutable).
 *
 * Why a builder and not hand-written JSON: a page's `hero.richText` and a post's
 * facts are Lexical documents, and hand-editing those is how a demo ends up with a
 * blank heading. The helper functions here are the same shapes `demo-packs` writes.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import sharp from 'sharp'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const outRoot = join(root, 'showcase-datasets')

const T = (text) => ({ detail: 0, format: 0, mode: 'normal', style: '', text, type: 'text', version: 1 })
const dirOf = (locale) => (locale === 'fa' ? 'rtl' : 'ltr')
const para = (text, locale) => ({
  children: [T(text)],
  direction: dirOf(locale),
  format: '',
  indent: 0,
  textFormat: 0,
  textStyle: '',
  type: 'paragraph',
  version: 1,
})
const heading = (text, tag, locale) => ({
  children: [T(text)],
  direction: dirOf(locale),
  format: '',
  indent: 0,
  tag,
  type: 'heading',
  version: 1,
})
const list = (rows, locale) => ({
  children: rows.map(([key, value], index) => ({
    children: [T(`${key}: ${value}`)],
    direction: dirOf(locale),
    format: '',
    indent: 0,
    type: 'listitem',
    value: index + 1,
    version: 1,
  })),
  direction: dirOf(locale),
  format: '',
  indent: 0,
  listType: 'bullet',
  start: 1,
  tag: 'ul',
  type: 'list',
  version: 1,
})
const rootLex = (children, locale) => ({
  root: { children, direction: dirOf(locale), format: '', indent: 0, type: 'root', version: 1 },
})
const bodyLex = (paragraphs, locale) => rootLex(paragraphs.map((text) => para(text, locale)), locale)
const media = (file, alt, width, height, mimeType = 'image/jpeg') => ({
  id: `media-${file}`,
  alt,
  filename: file,
  height,
  mimeType,
  url: `/api/media/file/${file}`,
  width,
})

const date = '2026-12-01T08:00:00.000Z'

const page = ({ id, slug, title, description, paragraphs, locale, hero, layout, noIndex = false }) => ({
  id,
  _status: 'published',
  createdAt: date,
  generateSlug: false,
  hero: hero ?? {
    richText: rootLex([heading(title, 'h1', locale), ...(paragraphs[0] ? [para(paragraphs[0], locale)] : [])], locale),
    type: 'lowImpact',
  },
  layout: layout ?? [{ blockType: 'content', columns: [{ richText: bodyLex(paragraphs, locale), size: 'full' }] }],
  meta: { description, title, ...(noIndex ? { robots: 'noindex' } : {}) },
  publishedAt: date,
  slug,
  title,
  updatedAt: date,
})

const post = ({ id, slug, title, summary, category, image, facts, paragraphs, locale }) => ({
  id,
  _status: 'published',
  categories: category ? [category] : [],
  content: rootLex(
    [
      ...(facts?.length ? [list(facts, locale)] : []),
      ...paragraphs.map((text) => para(text, locale)),
    ],
    locale,
  ),
  createdAt: date,
  generateSlug: false,
  heroImage: image,
  meta: { description: summary, image, title },
  publishedAt: date,
  slug,
  summary,
  title,
  updatedAt: date,
})

const term = (id, slug, name, menuOrder, taxonomyKey = 'category') => ({
  id,
  _status: 'published',
  createdAt: date,
  menuOrder,
  name,
  slug,
  taxonomyKey,
  title: name,
  updatedAt: date,
})

const findDoc = (docs, id) => docs.find((doc) => doc.id === id)

const writeDataset = (key, version, dataset) => {
  const dir = join(outRoot, key, `v${version}`)
  mkdirSync(join(dir, 'media'), { recursive: true })
  writeFileSync(join(dir, 'dataset.json'), `${JSON.stringify(dataset, null, 2)}\n`)
  return dir
}

const copy = (source, target) => {
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}

// ---------------------------------------------------------------------------
// café menu — store-shaped, shared by Coffee Poster and Daneh Coffee
// ---------------------------------------------------------------------------

const cafeCategories = [
  { id: 'term-coffee', slug: 'coffee', fa: 'قهوهٔ گرم', en: 'Hot coffee', order: 1 },
  { id: 'term-cold', slug: 'cold', fa: 'نوشیدنی سرد', en: 'Cold drinks', order: 2 },
  { id: 'term-brew', slug: 'brew', fa: 'دمی و فلتر', en: 'Brew bar', order: 3 },
  { id: 'term-pastry', slug: 'pastry', fa: 'شیرینی', en: 'Pastry', order: 4 },
]

const cafeProducts = [
  {
    id: 'product-espresso',
    slug: 'espresso',
    fa: 'اسپرسو',
    en: 'Espresso',
    summaryFa: 'دو شات، بلند، با کرمای غلیظ',
    summaryEn: 'Double shot, rich crema',
    price: 85000,
    category: 'term-coffee',
    order: 1,
    image: 'espresso.jpg',
    notesFa: 'دانهٔ ۷۰٪ عربیکا، ۳۰٪ روبوستا',
    notesEn: '70% arabica, 30% robusta',
    intensity: 9,
    artwork: 'espresso',
  },
  {
    id: 'product-americano',
    slug: 'americano',
    fa: 'آمریکانو',
    en: 'Americano',
    summaryFa: 'اسپرسو با آب داغ؛ روشن و تلخ',
    summaryEn: 'Espresso lengthened with hot water',
    price: 95000,
    category: 'term-coffee',
    order: 2,
    image: 'americano.jpg',
    notesFa: 'بدون شکر، بدون شیر',
    notesEn: 'No sugar, no milk',
    intensity: 7,
    artwork: 'americano',
  },
  {
    id: 'product-cappuccino',
    slug: 'cappuccino',
    fa: 'کاپوچینو',
    en: 'Cappuccino',
    summaryFa: 'اسپرسو، شیر بخارپز و فوم مخملی',
    summaryEn: 'Espresso, steamed milk, velvet foam',
    price: 115000,
    category: 'term-coffee',
    order: 3,
    image: 'cappuccino.jpg',
    notesFa: 'شیر کامل محلی',
    notesEn: 'Local whole milk',
    intensity: 6,
    artwork: 'cappuccino',
    variable: true,
    variations: [
      { key: 'small', fa: 'کوچک', en: 'Small', price: 115000 },
      { key: 'large', fa: 'بزرگ', en: 'Large', price: 135000 },
    ],
  },
  {
    id: 'product-latte',
    slug: 'latte',
    fa: 'لاته',
    en: 'Latte',
    summaryFa: 'ملایم، شیری و بلند',
    summaryEn: 'Soft, milky and long',
    price: 125000,
    category: 'term-coffee',
    order: 4,
    image: 'latte.jpg',
    notesFa: 'با شیر گیاهی هم سرو می‌شود',
    notesEn: 'Also with plant milk',
    intensity: 5,
    artwork: 'latte',
    variable: true,
    variations: [
      { key: 'small', fa: 'کوچک', en: 'Small', price: 125000 },
      { key: 'large', fa: 'بزرگ', en: 'Large', price: 145000 },
    ],
  },
  {
    id: 'product-cold-brew',
    slug: 'cold-brew',
    fa: 'کلد برو',
    en: 'Cold Brew',
    summaryFa: 'دم سرد ۱۸ ساعته روی یخ',
    summaryEn: '18-hour cold extraction over ice',
    price: 130000,
    category: 'term-cold',
    order: 5,
    image: 'cold-brew.jpg',
    notesFa: 'بدون شیر، با عطر شکلات تلخ',
    notesEn: 'No milk, dark chocolate notes',
    intensity: 8,
    artwork: 'flatwhite',
    modifiers: [
      {
        sourceId: 'mod-syrup',
        fa: 'شربت',
        en: 'Syrup',
        min: 0,
        max: 2,
        options: [
          { sourceId: 'mod-vanilla', fa: 'وانیل', en: 'Vanilla', delta: 15000 },
          { sourceId: 'mod-caramel', fa: 'کارامل', en: 'Caramel', delta: 15000 },
        ],
      },
    ],
  },
  {
    id: 'product-pour-over',
    slug: 'pour-over',
    fa: 'دمی V60',
    en: 'V60 Pour-over',
    summaryFa: 'دمی دستی، تک‌خاستگاه',
    summaryEn: 'Hand-brewed single origin',
    price: 140000,
    category: 'term-brew',
    order: 6,
    image: 'pour-over.jpg',
    notesFa: 'دانهٔ اتیوپی، برشتگی روشن',
    notesEn: 'Ethiopia, light roast',
    intensity: 7,
    artwork: 'mocha',
  },
  {
    id: 'product-mocha',
    slug: 'mocha',
    fa: 'موکا',
    en: 'Mocha',
    summaryFa: 'اسپرسو، شکلات تلخ و شیر',
    summaryEn: 'Espresso, dark chocolate and milk',
    price: 135000,
    category: 'term-coffee',
    order: 7,
    image: 'mocha.jpg',
    notesFa: 'با سس شکلات خانگی',
    notesEn: 'House chocolate sauce',
    intensity: 6,
    artwork: 'mocha',
    modifiers: [
      {
        sourceId: 'mod-milk',
        fa: 'نوع شیر',
        en: 'Milk',
        min: 1,
        max: 1,
        options: [
          { sourceId: 'mod-whole', fa: 'شیر کامل', en: 'Whole milk', delta: 0 },
          { sourceId: 'mod-oat', fa: 'شیر جو', en: 'Oat milk', delta: 20000 },
          { sourceId: 'mod-almond', fa: 'شیر بادام', en: 'Almond milk', delta: 20000 },
        ],
      },
    ],
  },
  {
    id: 'product-croissant',
    slug: 'butter-croissant',
    fa: 'کروسان کره‌ای',
    en: 'Butter Croissant',
    summaryFa: 'لایه‌لایه، تازه از فر',
    summaryEn: 'Flaky, baked this morning',
    price: 75000,
    category: 'term-pastry',
    order: 8,
    image: 'croissant.jpg',
    notesFa: 'با کرهٔ حیوانی',
    notesEn: 'Made with cultured butter',
    intensity: 0,
    artwork: 'double',
  },
  {
    id: 'product-cheesecake',
    slug: 'cheesecake',
    fa: 'چیزکیک نیویورکی',
    en: 'New York Cheesecake',
    summaryFa: 'بافت غلیظ با سس توت',
    summaryEn: 'Dense slice with berry sauce',
    price: 95000,
    category: 'term-pastry',
    order: 9,
    image: 'cheesecake.jpg',
    notesFa: 'یک برش، سرد',
    notesEn: 'One slice, served chilled',
    intensity: 0,
    artwork: 'macchiato',
  },
]

const cafeImageStyle = (seed, index) => {
  const palettes = [
    ['#6f4328', '#c98c4d', '#fff8e8'],
    ['#4c3125', '#a36840', '#f8f6ef'],
    ['#2f4f4f', '#b7a27a', '#f3efe4'],
    ['#5b3a29', '#d8a25e', '#fbf3df'],
  ]
  const [ink, accent, paper] = palettes[index % palettes.length]
  const cup = index % 3 === 0
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="675" viewBox="0 0 900 675">
  <rect width="900" height="675" fill="${paper}"/>
  <circle cx="760" cy="90" r="180" fill="${accent}" opacity="0.18"/>
  <rect x="0" y="520" width="900" height="155" fill="${ink}" opacity="0.08"/>
  ${cup
    ? `<path d="M300 250h250v150c0 78-56 130-125 130s-125-52-125-130V250z" fill="${ink}"/>
       <path d="M550 285h48c50 0 78 34 78 76s-30 74-78 74h-48" fill="none" stroke="${ink}" stroke-width="22"/>
       <ellipse cx="425" cy="250" rx="125" ry="26" fill="${accent}"/>
       <path d="M365 185c-20-35 20-52 0-88M425 180c-20-35 20-52 0-88M485 185c-20-35 20-52 0-88" fill="none" stroke="${accent}" stroke-width="10" stroke-linecap="round" opacity="0.7"/>`
    : `<circle cx="430" cy="330" r="170" fill="${ink}"/>
       <circle cx="430" cy="330" r="118" fill="${paper}"/>
       <path d="M330 330c55-95 145-95 200 0" fill="none" stroke="${accent}" stroke-width="18"/>
       <circle cx="620" cy="470" r="38" fill="${accent}" opacity="0.75"/>
       <circle cx="670" cy="420" r="26" fill="${ink}" opacity="0.55"/>`}
  <text x="70" y="620" fill="${ink}" font-family="serif" font-size="28" opacity="0.55">PARTO / ${String(seed).toUpperCase()}</text>
</svg>`
}

const buildCafe = () => {
  const version = 2
  const files = [
    'logo.svg', 'hero.jpg', 'espresso.jpg', 'americano.jpg', 'cappuccino.jpg', 'latte.jpg',
    'cold-brew.jpg', 'pour-over.jpg', 'mocha.jpg', 'croissant.jpg', 'cheesecake.jpg',
  ]
  const mediaManifest = Object.fromEntries(
    files.map((file) => [
      file,
      file === 'logo.svg'
        ? { alt: { fa: 'نشان کافه پرتو', en: 'Parto Coffee mark' }, height: 256, mimeType: 'image/svg+xml', width: 256 }
        : { alt: { fa: 'تصویر منوی کافه پرتو', en: 'Parto Coffee menu image' }, height: 675, mimeType: 'image/jpeg', width: 900 },
    ]),
  )

  const categories = {
    fa: cafeCategories.map((c) => term(c.id, c.slug, c.fa, c.order, 'cafe_menu_category')),
    en: cafeCategories.map((c) => term(c.id, c.slug, c.en, c.order, 'cafe_menu_category')),
  }

  const productsFor = (locale) =>
    cafeProducts.map((p) => {
      const cat = findDoc(categories[locale], p.category)
      const localized = (fa, en) => (locale === 'fa' ? fa : en)
      const variations = p.variations?.map((v) => ({
        key: v.key,
        label: localized(v.fa, v.en),
        price: v.price,
        active: true,
        trackInventory: true,
        inventory: 24,
        attributeValues: { size: v.key },
      }))
      const modifierGroups = p.modifiers?.map((group) => ({
        sourceId: group.sourceId,
        label: localized(group.fa, group.en),
        minSelections: group.min,
        maxSelections: group.max,
        active: true,
        menuOrder: 0,
        options: group.options.map((option) => ({
          sourceId: option.sourceId,
          label: localized(option.fa, option.en),
          priceDelta: option.delta,
          active: true,
          menuOrder: 0,
        })),
      }))
      return {
        id: p.id,
        _status: 'published',
        attributes: [
          {
            key: 'english',
            name: 'English',
            options: [{ value: p.en }],
            visible: false,
          },
        ],
        body: bodyLex(
          [
            localized(p.summaryFa, p.summaryEn),
            localized(
              'هر فنجان با دانهٔ تازهٔ همین هفته و آب فیلترشده دم می‌شود.',
              'Every cup is brewed with beans roasted this week and filtered water.',
            ),
          ],
          locale,
        ),
        createdAt: date,
        gallery: [media(p.image, localized(p.fa, p.en), 900, 675)],
        image: media(p.image, localized(p.fa, p.en), 900, 675),
        inventory: 40,
        menuAvailability: 'available',
        menuOrder: p.order,
        menuSourceId: `demo-${p.slug}`,
        menuSourceSystem: 'biza_miz',
        modifierGroups,
        preview: {
          artwork: p.artwork,
          category: cat?.name ?? '',
          description: localized(p.summaryFa, p.summaryEn),
          intensity: p.intensity,
          notes: localized(p.notesFa, p.notesEn),
          temperature: locale === 'fa' ? 'گرم' : 'Hot',
          volume: p.variations ? '' : '۲۴۰',
        },
        price: p.variations?.[0]?.price ?? p.price,
        productType: p.variations ? 'variable' : 'simple',
        publishedAt: date,
        slug: p.slug,
        summary: localized(p.summaryFa, p.summaryEn),
        terms: cat ? [cat] : [],
        title: localized(p.fa, p.en),
        trackInventory: true,
        updatedAt: date,
        variations,
      }
    })

  const homeFor = (locale) => {
    const fa = locale === 'fa'
    return page({
      id: 'page-home',
      slug: 'home',
      title: fa ? 'کافه پرتو — منوی امروز' : 'Parto Coffee — today’s menu',
      description: fa
        ? 'منوی فصلی کافه پرتو: قهوهٔ تازه، دمی دستی و شیرینی خانگی.'
        : 'Parto Coffee’s seasonal menu: fresh coffee, hand-brewed filters and house pastry.',
      paragraphs: fa
        ? ['از دل یک کارگاه کوچک در تهران، هر روز صبح دانه‌ها را برای فنجان شما آماده می‌کنیم.']
        : ['From a small Tehran workshop, we prepare the beans for your cup every morning.'],
      locale,
      hero: {
        richText: rootLex(
          [heading(fa ? 'کافه پرتو' : 'Parto Coffee', 'h1', locale), para(fa ? 'قهوهٔ تازه، هر روز' : 'Fresh coffee, every day', locale)],
          locale,
        ),
        media: media('hero.jpg', fa ? 'میز کافه پرتو' : 'Parto Coffee table', 900, 675),
        type: 'mediumImpact',
      },
      layout: [
        {
          blockType: 'productGrid',
          heading: fa ? 'منوی امروز' : 'Today’s menu',
          intro: fa
            ? 'دسته‌ها به ترتیب منوی کافه؛ روی هر آیتم بزنید تا اندازه و افزودنی‌ها را ببینید.'
            : 'Categories follow the café menu order; open an item to choose size and add-ons.',
          limit: 12,
          mode: 'cafe',
          populateBy: 'collection',
          showBuyButton: false,
        },
        {
          blockType: 'content',
          columns: [
            {
              richText: bodyLex(
                fa
                  ? [
                      'ساعت کار: شنبه تا پنجشنبه، ۸ تا ۲۲.',
                      'نشانی: تهران، خیابان نمونه، پلاک ۱۲.',
                    ]
                  : [
                      'Open Saturday to Thursday, 8:00–22:00.',
                      'Address: 12 Sample Street, Tehran.',
                    ],
                locale,
              ),
              size: 'full',
            },
          ],
        },
      ],
    })
  }

  const aboutFor = (locale) => {
    const fa = locale === 'fa'
    return page({
      id: 'page-about',
      slug: 'about',
      title: fa ? 'دربارهٔ پرتو' : 'About Parto',
      description: fa ? 'داستان کافه پرتو و تیم کوچک آن.' : 'The story of Parto Coffee and its small team.',
      paragraphs: fa
        ? [
            'پرتو از یک پیشخوان کوچک شروع شد؛ با یک آسیاب دستی و چند صندلی چوبی.',
            'امروز همان تیم با دو برشته‌کار محلی کار می‌کند و هر هفته منو را با فصل هماهنگ می‌کند.',
            'باور ما ساده است: قهوهٔ خوب، شیر محلی و وقت گذاشتن برای هر فنجان.',
          ]
        : [
            'Parto started at a small counter, with a hand grinder and a few wooden chairs.',
            'Today the same team works with two local roasters and adjusts the menu with the season.',
            'Our belief is simple: good coffee, local milk and time for every cup.',
          ],
      locale,
    })
  }

  const contactFor = (locale) => {
    const fa = locale === 'fa'
    return page({
      id: 'page-contact',
      slug: 'contact',
      title: fa ? 'تماس و نشانی' : 'Contact',
      description: fa ? 'نشانی، تلفن و ساعات کاری کافه پرتو.' : 'Parto Coffee address, phone and hours.',
      paragraphs: fa ? ['برای رزرو گروهی یا سفارش شیرینی تماس بگیرید.'] : ['Call us for group bookings or pastry orders.'],
      locale,
      layout: [
        {
          blockType: 'contact',
          address: fa ? 'تهران، خیابان نمونه، پلاک ۱۲' : '12 Sample Street, Tehran',
          email: 'hello@parto.example',
          heading: fa ? 'کافه پرتو' : 'Parto Coffee',
          hours: fa ? 'شنبه تا پنجشنبه، ۸ تا ۲۲' : 'Sat–Thu, 8:00–22:00',
          latitude: 35.7448,
          longitude: 51.4105,
          phones: ['02100000012'],
        },
      ],
    })
  }

  const menu = (locale) => {
    const fa = locale === 'fa'
    return {
      id: 'menu-primary',
      _status: 'published',
      createdAt: date,
      isActive: true,
      items: [
        { key: 'home', label: fa ? 'منو' : 'Menu', menuOrder: 1, reference: { relationTo: 'pages', value: findDoc([homeFor(locale)], 'page-home') }, status: 'published' },
        { key: 'about', label: fa ? 'درباره ما' : 'About', menuOrder: 2, reference: { relationTo: 'pages', value: aboutFor(locale) }, status: 'published' },
        { key: 'contact', label: fa ? 'تماس' : 'Contact', menuOrder: 3, reference: { relationTo: 'pages', value: contactFor(locale) }, status: 'published' },
      ],
      locations: ['header', 'footer'],
      location: 'header',
      name: 'Primary',
      slug: 'primary',
      updatedAt: date,
    }
  }

  const docs = {
    pages: { fa: [homeFor('fa'), aboutFor('fa'), contactFor('fa')], en: [homeFor('en'), aboutFor('en'), contactFor('en')] },
    products: { fa: productsFor('fa'), en: productsFor('en') },
    categories: categories,
    'cafe-menu-categories': categories,
    'taxonomy-definitions': {
      fa: [{ id: 'taxonomy-cafe', taxonomyKey: 'cafe_menu_category', title: 'دستهٔ منوی کافه', updatedAt: date }],
      en: [{ id: 'taxonomy-cafe', taxonomyKey: 'cafe_menu_category', title: 'Café menu category', updatedAt: date }],
    },
    'taxonomy-terms': categories,
    menus: { fa: [menu('fa')], en: [menu('en')] },
    header: {
      fa: [{ id: 'header', navItems: menu('fa').items.map((item) => ({ link: { label: item.label, type: 'reference', reference: item.reference } })), updatedAt: date }],
      en: [{ id: 'header', navItems: menu('en').items.map((item) => ({ link: { label: item.label, type: 'reference', reference: item.reference } })), updatedAt: date }],
    },
    footer: {
      fa: [{ id: 'footer', navItems: menu('fa').items.map((item) => ({ link: { label: item.label, type: 'reference', reference: item.reference } })), updatedAt: date }],
      en: [{ id: 'footer', navItems: menu('en').items.map((item) => ({ link: { label: item.label, type: 'reference', reference: item.reference } })), updatedAt: date }],
    },
    store: {
      fa: [{ id: 'store', currency: 'IRT', paymentProvider: 'manual', updatedAt: date }],
      en: [{ id: 'store', currency: 'IRT', paymentProvider: 'manual', updatedAt: date }],
    },
    theme: {
      fa: [{ id: 'theme', ...cafeDesign, updatedAt: date }],
      en: [{ id: 'theme', ...cafeDesign, updatedAt: date }],
    },
  }

  const dataset = {
    key: 'cafe-menu',
    version,
    siteType: 'store',
    locales: ['fa', 'en'],
    defaultLocale: 'fa',
    currency: 'IRT',
    name: { fa: 'کافه پرتو', en: 'Parto Coffee' },
    slug: 'parto-coffee',
    branding: {
      displayName: { fa: 'کافه پرتو', en: 'Parto Coffee' },
      shortName: { fa: 'پرتو', en: 'PARTO' },
      tagline: { fa: 'قهوهٔ تازه، هر روز', en: 'Fresh coffee, every day' },
      logo: 'logo.svg',
    },
    design: cafeDesign,
    bindings: {
      home: { type: 'page', id: 'page-home' },
      about: { type: 'page', id: 'page-about' },
      heroImage: { type: 'media', id: 'hero.jpg' },
    },
    verifyPaths: ['/', '/menu', '/en'],
    collections: docs,
    media: mediaManifest,
    notes: 'Shared café menu for Coffee Poster and Daneh Coffee. Fictional brand, Toman prices.',
  }

  const dir = writeDataset('cafe-menu', version, dataset)
  const mediaDir = join(dir, 'media')
  writeFileSync(
    join(mediaDir, 'logo.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
      <rect width="256" height="256" rx="48" fill="#6f4328"/>
      <path d="M70 88h94v58c0 34-22 54-47 54s-47-20-47-54V88z" fill="#fff8e8"/>
      <path d="M164 102h18c22 0 34 14 34 32s-13 31-34 31h-18" fill="none" stroke="#fff8e8" stroke-width="12"/>
      <path d="M96 70c-8-14 8-20 0-34M124 66c-8-14 8-20 0-34M152 70c-8-14 8-20 0-34" fill="none" stroke="#c98c4d" stroke-width="6" stroke-linecap="round"/>
    </svg>`,
  )
  for (const p of cafeProducts) {
    const file = join(mediaDir, p.image)
    const svg = cafeImageStyle(p.slug, cafeProducts.indexOf(p))
    // synchronous placeholder; overwritten by sharp below
    writeFileSync(file.replace(/\.jpg$/, '.svg'), svg)
  }
  writeFileSync(join(mediaDir, 'hero.jpg.svg'), cafeImageStyle('hero', 0))
}

const cafeDesign = {
  accent: '#c98c4d',
  background: '#fff8e8',
  foreground: '#35241b',
  lineHeight: 1.8,
  primary: '#6f4328',
  radius: 'lg',
}

// ---------------------------------------------------------------------------
// architecture — built on the Graphite pack
// ---------------------------------------------------------------------------

const buildArchitecture = () => {
  const version = 1
  const pack = JSON.parse(readFileSync(join(root, 'demo-packs', 'graphite', 'pack.json'), 'utf8'))
  const mediaFiles = new Set(pack.posts.map((p) => p.image))
  const mediaManifest = {}
  for (const file of mediaFiles) {
    mediaManifest[file] = {
      alt: { fa: 'تصویر پروژهٔ دفتر گرافیت', en: 'Graphite studio project image' },
      height: 625,
      mimeType: 'image/jpeg',
      width: 1000,
    }
  }
  mediaManifest['logo.svg'] = {
    alt: { fa: 'نشان گرافیت', en: 'Graphite mark' },
    height: 256,
    mimeType: 'image/svg+xml',
    width: 256,
  }
  mediaManifest['studio.jpg'] = {
    alt: { fa: 'دفتر معماری گرافیت', en: 'Graphite architecture studio' },
    height: 675,
    mimeType: 'image/jpeg',
    width: 900,
  }

  const categories = {
    fa: [
      term('term-projects', 'projects', 'پروژه‌ها', 1),
      term('term-education', 'education', 'آموزش', 2),
      term('term-notes', 'notes', 'یادداشت‌ها', 3),
    ],
    en: [
      term('term-projects', 'projects', 'Projects', 1),
      term('term-education', 'education', 'Education', 2),
      term('term-notes', 'notes', 'Notes', 3),
    ],
  }

  const imageFor = (file, locale) =>
    media(file, locale === 'fa' ? 'تصویر پروژهٔ دفتر گرافیت' : 'Graphite studio project image', 1000, 625)

  const postsFor = (locale) =>
    pack.posts
      .filter((p) => ['projects', 'education'].includes(p.category))
      .map((p) => {
        const category = findDoc(categories[locale], p.category === 'projects' ? 'term-projects' : 'term-education')
        return post({
          id: `post-${p.slug}`,
          slug: p.slug,
          title: p.title[locale],
          summary: p.text[locale],
          category,
          image: imageFor(p.image, locale),
          facts: p.facts[locale],
          paragraphs: [p.text[locale], p.more[locale]],
          locale,
        })
      })

  const notesFor = (locale) => {
    const fa = locale === 'fa'
    const notes = [
      {
        id: 'post-daylight',
        slug: 'daylight-first',
        fa: 'نور اول، دیوار بعد',
        en: 'Daylight first, walls second',
        summaryFa: 'چرا در گرافیت پیش از هر تصمیم، مسیر نور را می‌کشیم.',
        summaryEn: 'Why Graphite draws the path of daylight before deciding on walls.',
        bodyFa: [
          'در هر پروژه، پیش از پلان، یک نمودار ساده از حرکت خورشید می‌کشیم.',
          'این نمودار تعیین می‌کند کجا دیوار، کجا بازشو و کجا حیاط باشد.',
        ],
        bodyEn: [
          'On every project, before the plan, we draw a simple diagram of the sun’s path.',
          'That diagram decides where a wall, an opening and a courtyard belong.',
        ],
      },
      {
        id: 'post-brick',
        slug: 'brick-and-time',
        fa: 'آجر و زمان',
        en: 'Brick and time',
        summaryFa: 'دربارهٔ دیوار آجری کتابخانه و کاری که زمان با مصالح می‌کند.',
        summaryEn: 'On the library’s brick wall and what time does to materials.',
        bodyFa: ['آجر ارزان نیست؛ اما درست چیده شود، سال‌ها کار می‌کند.', 'ما الگوی آجر را از نور و سایهٔ محله گرفتیم.'],
        bodyEn: ['Brick is not cheap; but laid well it works for decades.', 'We took the brick pattern from the neighbourhood’s light and shadow.'],
      },
    ]
    return notes.map((n) =>
      post({
        id: n.id,
        slug: n.slug,
        title: fa ? n.fa : n.en,
        summary: fa ? n.summaryFa : n.summaryEn,
        category: findDoc(categories[locale], 'term-notes'),
        image: imageFor(fa ? 'brick-library.jpg' : 'market-renewal.jpg', locale),
        facts: [],
        paragraphs: fa ? n.bodyFa : n.bodyEn,
        locale,
      }),
    )
  }

  const pageFor = (locale, id, slug, titleFa, titleEn, descFa, descEn, paragraphsFa, paragraphsEn, contact) => {
    const fa = locale === 'fa'
    return page({
      id,
      slug,
      title: fa ? titleFa : titleEn,
      description: fa ? descFa : descEn,
      paragraphs: fa ? paragraphsFa : paragraphsEn,
      locale,
      hero: {
        richText: rootLex([heading(fa ? titleFa : titleEn, 'h1', locale)], locale),
        media: media('studio.jpg', fa ? 'دفتر گرافیت' : 'Graphite studio', 900, 675),
        type: 'mediumImpact',
      },
      layout: [
        {
          blockType: 'content',
          columns: [{ richText: bodyLex(fa ? paragraphsFa : paragraphsEn, locale), size: 'full' }],
        },
        ...(contact
          ? [
              {
                blockType: 'contact',
                address: fa ? 'تهران، خیابان ولیعصر، کوچهٔ نمونه، پلاک ۱۲' : '12 Sample Alley, Valiasr St, Tehran',
                email: 'studio@example.com',
                heading: fa ? 'دفتر' : 'Studio',
                hours: fa ? 'شنبه تا چهارشنبه، ۹ تا ۱۷' : 'Saturday to Wednesday, 9:00–17:00',
                latitude: 35.7448,
                longitude: 51.4105,
                phones: ['02100000000'],
              },
            ]
          : []),
      ],
    })
  }

  const pagesFor = (locale) => [
    pageFor(
      locale,
      'page-home',
      'home',
      'گرافیت — دفتر معماری',
      'Graphite — architecture office',
      'دفتر معماری گرافیت: طراحی خانه، فضای کار و ساختمان‌های عمومی با نگاهی ساده و ماندگار.',
      'Graphite architecture office: homes, workplaces and public buildings, designed simply and to last.',
      ['ما خانه، فضای کار و ساختمان‌های عمومی را با نور، مصالح بومی و ساختاری روشن طراحی می‌کنیم.'],
      ['We design homes, workplaces and public buildings around daylight, local materials and a clear structure.'],
    ),
    pageFor(
      locale,
      'page-about',
      'about',
      'درباره ما',
      'About',
      'گرافیت دفتری کوچک در تهران است که از سال ۱۳۹۲ روی پروژه‌های مسکونی و عمومی کار می‌کند.',
      'Graphite is a small Tehran studio working on residential and public projects since 2013.',
      [
        'گرافیت دفتری کوچک در تهران است که از سال ۱۳۹۲ روی پروژه‌های مسکونی، اداری و عمومی کار می‌کند.',
        'باور داریم معماری خوب از شناخت دقیق زمین، اقلیم و زندگی روزمرهٔ کسانی که در آن ساکن می‌شوند آغاز می‌شود.',
        'تیم ما معماران، طراحان داخلی و مهندسان سازه را کنار هم می‌آورد تا هر پروژه از ایده تا اجرا یک‌دست بماند.',
      ],
      [
        'Graphite is a small Tehran studio working on residential, office and public projects since 2013.',
        'We believe good architecture starts with a close reading of the site, the climate and the everyday life of the people who will use it.',
        'Our team brings architects, interior designers and structural engineers together so each project stays coherent from idea to construction.',
      ],
    ),
    pageFor(
      locale,
      'page-services',
      'services',
      'خدمات',
      'Services',
      'طراحی معماری، طراحی داخلی، نظارت بر اجرا و مشاورهٔ بازسازی.',
      'Architectural design, interior design, site supervision and renovation advice.',
      [
        'طراحی معماری — از مطالعات اولیه و طرح مفهومی تا نقشه‌های اجرایی و اخذ پروانه.',
        'طراحی داخلی — چیدمان، نورپردازی، انتخاب مصالح و طراحی مبلمان سفارشی.',
        'نظارت بر اجرا — حضور منظم در کارگاه تا ساختمان همان‌گونه ساخته شود که طراحی شده است.',
        'مشاورهٔ بازسازی — ارزیابی ساختمان موجود و پیشنهاد راه‌حل‌های کم‌هزینه و ماندگار.',
      ],
      [
        'Architectural design — from early studies and concept design to construction drawings and permits.',
        'Interior design — layout, lighting, material selection and bespoke furniture.',
        'Site supervision — regular visits so the building is built the way it was designed.',
        'Renovation advice — assessing an existing building and proposing lasting, economical solutions.',
      ],
    ),
    pageFor(
      locale,
      'page-contact',
      'contact',
      'تماس',
      'Contact',
      'نشانی، تلفن و ساعات کاری دفتر گرافیت.',
      'Address, phone and office hours of Graphite.',
      ['برای گفت‌وگو دربارهٔ پروژهٔ خود با ما تماس بگیرید یا در ساعات کاری به دفتر سر بزنید.'],
      ['Get in touch to talk about your project, or visit the studio during office hours.'],
      true,
    ),
  ]

  const navFor = (locale) => {
    const pages = pagesFor(locale)
    const fa = locale === 'fa'
    return {
      id: 'menu-primary',
      _status: 'published',
      createdAt: date,
      isActive: true,
      items: [
        { key: 'home', label: fa ? 'خانه' : 'Home', menuOrder: 1, reference: { relationTo: 'pages', value: findDoc(pages, 'page-home') }, status: 'published' },
        { key: 'about', label: fa ? 'دفتر' : 'Studio', menuOrder: 2, reference: { relationTo: 'pages', value: findDoc(pages, 'page-about') }, status: 'published' },
        { key: 'projects', label: fa ? 'پروژه‌ها' : 'Projects', menuOrder: 3, url: '/projects', status: 'published' },
        { key: 'education', label: fa ? 'آموزش' : 'Education', menuOrder: 4, url: '/education', status: 'published' },
        { key: 'blog', label: fa ? 'یادداشت' : 'Notes', menuOrder: 5, url: '/blog', status: 'published' },
        { key: 'contact', label: fa ? 'تماس' : 'Contact', menuOrder: 6, reference: { relationTo: 'pages', value: findDoc(pages, 'page-contact') }, status: 'published' },
      ],
      locations: ['header', 'footer'],
      location: 'header',
      name: 'Primary',
      slug: 'primary',
      updatedAt: date,
    }
  }

  const form = {
    id: 'form-contact',
    title: 'فرم تماس',
    fields: [
      { name: 'name', label: 'نام', blockType: 'text', required: true, width: 50 },
      { name: 'email', label: 'ایمیل', blockType: 'email', required: true, width: 50 },
      { name: 'message', label: 'پیام', blockType: 'textarea', required: true, width: 100 },
    ],
    submitButtonLabel: 'ارسال',
    confirmationMessage: 'پیام شما ثبت شد. به‌زودی پاسخ می‌دهیم.',
    updatedAt: date,
  }

  const docs = {
    pages: { fa: pagesFor('fa'), en: pagesFor('en') },
    posts: { fa: [...postsFor('fa'), ...notesFor('fa')], en: [...postsFor('en'), ...notesFor('en')] },
    categories,
    menus: { fa: [navFor('fa')], en: [navFor('en')] },
    header: {
      fa: [{ id: 'header', navItems: navFor('fa').items.map((item) => ({ link: item }) ), updatedAt: date }],
      en: [{ id: 'header', navItems: navFor('en').items.map((item) => ({ link: item })), updatedAt: date }],
    },
    footer: {
      fa: [{ id: 'footer', navItems: navFor('fa').items.slice(0, 4).map((item) => ({ link: item })), updatedAt: date }],
      en: [{ id: 'footer', navItems: navFor('en').items.slice(0, 4).map((item) => ({ link: item })), updatedAt: date }],
    },
    forms: { fa: [form], en: [form] },
    'taxonomy-definitions': {
      fa: [{ id: 'taxonomy-category', taxonomyKey: 'category', title: 'دسته‌بندی', updatedAt: date }],
      en: [{ id: 'taxonomy-category', taxonomyKey: 'category', title: 'Category', updatedAt: date }],
    },
    'taxonomy-terms': categories,
    store: {
      fa: [{ id: 'store', currency: 'IRT', paymentProvider: 'manual', updatedAt: date }],
      en: [{ id: 'store', currency: 'IRT', paymentProvider: 'manual', updatedAt: date }],
    },
    theme: {
      fa: [{ id: 'theme', ...archDesign, updatedAt: date }],
      en: [{ id: 'theme', ...archDesign, updatedAt: date }],
    },
  }

  const dataset = {
    key: 'architecture',
    version,
    siteType: 'portfolio',
    locales: ['fa', 'en'],
    defaultLocale: 'fa',
    currency: 'IRT',
    name: { fa: 'دفتر معماری گرافیت', en: 'Graphite Architecture' },
    slug: 'graphite',
    branding: {
      displayName: { fa: 'گرافیت', en: 'Graphite' },
      shortName: { fa: 'گرافیت', en: 'Graphite' },
      tagline: { fa: 'معماری برای زندگی روزمره', en: 'Architecture for everyday life' },
      logo: 'logo.svg',
    },
    design: archDesign,
    bindings: {
      home: { type: 'page', id: 'page-home' },
      homePage: { type: 'page', id: 'page-home' },
      about: { type: 'page', id: 'page-about' },
      aboutPage: { type: 'page', id: 'page-about' },
      servicesPage: { type: 'page', id: 'page-services' },
      contact: { type: 'page', id: 'page-contact' },
      contactPage: { type: 'page', id: 'page-contact' },
      projectsCategory: { type: 'category', id: 'term-projects' },
      educationCategory: { type: 'category', id: 'term-education' },
      blogCategory: { type: 'category', id: 'term-notes' },
      contactForm: { type: 'form', id: 'form-contact' },
    },
    verifyPaths: [
      '/',
      '/en',
      '/about',
      '/en/about',
      '/contact',
      '/projects',
      '/projects/sea-house',
      '/en/projects/sea-house',
      '/education/sketching-basics',
      '/blog/daylight-first',
    ],
    collections: docs,
    media: mediaManifest,
    notes: 'Built on demo-packs/graphite. Fictional studio, Persian and English.',
  }

  const dir = writeDataset('architecture', version, dataset)
  const mediaDir = join(dir, 'media')
  const source = join(root, 'demo-packs', 'graphite', 'images')
  for (const file of mediaFiles) copy(join(source, file), join(mediaDir, file))
  copy(join(source, 'courtyard-office.jpg'), join(mediaDir, 'studio.jpg'))
  writeFileSync(
    join(mediaDir, 'logo.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
      <rect width="256" height="256" fill="#ffffff"/>
      <path d="M64 192V96l64-40 64 40v96h-44v-60h-40v60H64z" fill="none" stroke="#111" stroke-width="8"/>
      <path d="M88 96h80M88 120h80" stroke="#111" stroke-width="4"/>
    </svg>`,
  )
}

const archDesign = {
  accent: '#111111',
  background: '#ffffff',
  foreground: '#111111',
  lineHeight: 1.8,
  primary: '#111111',
  radius: 'none',
}

// ---------------------------------------------------------------------------
// retail, portfolio, business — the catalogue backfill
// ---------------------------------------------------------------------------

const genericImageStyle = (label, index, palette) => {
  const [ink, accent, paper] = palette
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="675" viewBox="0 0 900 675">
    <rect width="900" height="675" fill="${paper}"/>
    <circle cx="760" cy="100" r="170" fill="${accent}" opacity="0.16"/>
    <rect x="150" y="170" width="600" height="380" rx="12" fill="${ink}" opacity="0.08"/>
    <rect x="210" y="230" width="480" height="260" rx="8" fill="${paper}" stroke="${ink}" stroke-width="6"/>
    <circle cx="450" cy="360" r="78" fill="${accent}" opacity="0.85"/>
    <text x="210" y="550" fill="${ink}" font-family="sans-serif" font-size="26" opacity="0.6">${label} / ${String(index + 1).padStart(2, '0')}</text>
  </svg>`
}

const buildCommerceLike = ({ key, siteType, nameFa, nameEn, brandFa, brandEn, categories, products, descriptionFa, descriptionEn, palette }) => {
  const version = 1
  const categoriesFa = categories.map((c, i) => term(`term-${c.slug}`, c.slug, c.fa, i + 1))
  const categoriesEn = categories.map((c, i) => term(`term-${c.slug}`, c.slug, c.en, i + 1))
  const files = ['logo.svg', 'hero.jpg', ...products.map((p) => p.image)]
  const mediaManifest = Object.fromEntries(
    files.map((file) => [
      file,
      file === 'logo.svg'
        ? { alt: { fa: `نشان ${brandFa}`, en: `${brandEn} mark` }, height: 256, mimeType: 'image/svg+xml', width: 256 }
        : { alt: { fa: `تصویر ${brandFa}`, en: `${brandEn} image` }, height: 675, mimeType: 'image/jpeg', width: 900 },
    ]),
  )

  const productsFor = (locale) => {
    const fa = locale === 'fa'
    const cats = fa ? categoriesFa : categoriesEn
    return products.map((p) => ({
      id: `product-${p.slug}`,
      _status: 'published',
      body: bodyLex(fa ? p.bodyFa : p.bodyEn, locale),
      createdAt: date,
      gallery: [media(p.image, fa ? p.fa : p.en, 900, 675)],
      image: media(p.image, fa ? p.fa : p.en, 900, 675),
      inventory: 12,
      menuAvailability: 'available',
      price: p.price,
      productType: 'simple',
      publishedAt: date,
      slug: p.slug,
      summary: fa ? p.summaryFa : p.summaryEn,
      terms: [findDoc(cats, `term-${p.category}`)],
      title: fa ? p.fa : p.en,
      trackInventory: true,
      updatedAt: date,
    }))
  }

  const home = (locale) => {
    const fa = locale === 'fa'
    return page({
      id: 'page-home',
      slug: 'home',
      title: fa ? nameFa : nameEn,
      description: fa ? descriptionFa : descriptionEn,
      paragraphs: fa ? [descriptionFa] : [descriptionEn],
      locale,
      hero: {
        richText: rootLex([heading(fa ? nameFa : nameEn, 'h1', locale), para(fa ? descriptionFa : descriptionEn, locale)], locale),
        media: media('hero.jpg', fa ? brandFa : brandEn, 900, 675),
        type: 'mediumImpact',
      },
      layout: siteType === 'store'
        ? [
            {
              blockType: 'productGrid',
              heading: fa ? 'منتخب‌ها' : 'Featured',
              limit: 8,
              mode: 'catalog',
              populateBy: 'collection',
              showBuyButton: false,
            },
          ]
        : [{ blockType: 'content', columns: [{ richText: bodyLex(fa ? [descriptionFa] : [descriptionEn], locale), size: 'full' }] }],
    })
  }

  const about = (locale) => {
    const fa = locale === 'fa'
    return page({
      id: 'page-about',
      slug: 'about',
      title: fa ? 'درباره ما' : 'About',
      description: fa ? `داستان ${brandFa}` : `The ${brandEn} story`,
      paragraphs: fa
        ? [`${brandFa} یک کسب‌وکار نمونه است که برای نمایش پوسته ساخته شده.`, 'همهٔ نام‌ها، تصاویر و قیمت‌ها خیالی و قابل تغییر هستند.']
        : [`${brandEn} is a sample business created for a theme demo.`, 'All names, images and prices are fictional and editable.'],
      locale,
    })
  }

  const contact = (locale) => {
    const fa = locale === 'fa'
    return page({
      id: 'page-contact',
      slug: 'contact',
      title: fa ? 'تماس' : 'Contact',
      description: fa ? 'راه‌های ارتباطی' : 'How to reach us',
      paragraphs: fa ? ['برای همکاری پیام بدهید.'] : ['Send us a message to work together.'],
      locale,
      layout: [
        {
          blockType: 'contact',
          address: fa ? 'تهران، خیابان نمونه، پلاک ۱' : '1 Sample Street, Tehran',
          email: 'hello@example.com',
          heading: fa ? 'دفتر' : 'Office',
          hours: fa ? 'شنبه تا چهارشنبه، ۹ تا ۱۷' : 'Sat–Wed, 9:00–17:00',
          latitude: 35.7448,
          longitude: 51.4105,
          phones: ['02100000001'],
        },
      ],
    })
  }

  const menuFor = (locale) => {
    const pages = [home(locale), about(locale), contact(locale)]
    const fa = locale === 'fa'
    return {
      id: 'menu-primary',
      _status: 'published',
      createdAt: date,
      isActive: true,
      items: [
        { key: 'home', label: fa ? 'خانه' : 'Home', menuOrder: 1, reference: { relationTo: 'pages', value: findDoc(pages, 'page-home') }, status: 'published' },
        { key: 'about', label: fa ? 'درباره ما' : 'About', menuOrder: 2, reference: { relationTo: 'pages', value: findDoc(pages, 'page-about') }, status: 'published' },
        { key: 'contact', label: fa ? 'تماس' : 'Contact', menuOrder: 3, reference: { relationTo: 'pages', value: findDoc(pages, 'page-contact') }, status: 'published' },
      ],
      locations: ['header', 'footer'],
      location: 'header',
      name: 'Primary',
      slug: 'primary',
      updatedAt: date,
    }
  }

  const form = {
    id: 'form-contact',
    title: 'فرم تماس',
    fields: [
      { name: 'name', label: 'نام', blockType: 'text', required: true, width: 50 },
      { name: 'email', label: 'ایمیل', blockType: 'email', required: true, width: 50 },
      { name: 'message', label: 'پیام', blockType: 'textarea', required: true, width: 100 },
    ],
    submitButtonLabel: 'ارسال',
    confirmationMessage: 'پیام شما ثبت شد.',
    updatedAt: date,
  }

  const docs = {
    pages: { fa: [home('fa'), about('fa'), contact('fa')], en: [home('en'), about('en'), contact('en')] },
    products: { fa: productsFor('fa'), en: productsFor('en') },
    categories: { fa: categoriesFa, en: categoriesEn },
    forms: { fa: [form], en: [form] },
    menus: { fa: [menuFor('fa')], en: [menuFor('en')] },
    header: {
      fa: [{ id: 'header', navItems: menuFor('fa').items.map((item) => ({ link: item })), updatedAt: date }],
      en: [{ id: 'header', navItems: menuFor('en').items.map((item) => ({ link: item })), updatedAt: date }],
    },
    footer: {
      fa: [{ id: 'footer', navItems: menuFor('fa').items.map((item) => ({ link: item })), updatedAt: date }],
      en: [{ id: 'footer', navItems: menuFor('en').items.map((item) => ({ link: item })), updatedAt: date }],
    },
    store: {
      fa: [{ id: 'store', currency: 'IRT', paymentProvider: 'manual', updatedAt: date }],
      en: [{ id: 'store', currency: 'IRT', paymentProvider: 'manual', updatedAt: date }],
    },
    theme: {
      fa: [{ id: 'theme', ...palette, updatedAt: date }],
      en: [{ id: 'theme', ...palette, updatedAt: date }],
    },
  }

  const dataset = {
    key,
    version,
    siteType,
    locales: ['fa', 'en'],
    defaultLocale: 'fa',
    currency: 'IRT',
    name: { fa: nameFa, en: nameEn },
    slug: key,
    branding: {
      displayName: { fa: brandFa, en: brandEn },
      shortName: { fa: brandFa, en: brandEn },
      tagline: { fa: descriptionFa, en: descriptionEn },
      logo: 'logo.svg',
    },
    design: palette,
    bindings: {
      home: { type: 'page', id: 'page-home' },
      homePage: { type: 'page', id: 'page-home' },
      about: { type: 'page', id: 'page-about' },
      aboutPage: { type: 'page', id: 'page-about' },
      contact: { type: 'page', id: 'page-contact' },
      contactPage: { type: 'page', id: 'page-contact' },
      ...(key === 'business'
        ? {
            demo: { type: 'page', id: 'page-contact' },
            features: { type: 'page', id: 'page-about' },
            pricing: { type: 'page', id: 'page-about' },
            restaurants: { type: 'page', id: 'page-home' },
            demoForm: { type: 'form', id: 'form-contact' },
          }
        : {}),
      ...(key === 'portfolio'
        ? {
            projectsCategory: { type: 'category', id: 'term-identity' },
            objectsCategory: { type: 'category', id: 'term-digital' },
            contactForm: { type: 'form', id: 'form-contact' },
            careersForm: { type: 'form', id: 'form-contact' },
          }
        : {}),
      ...(key === 'portfolio' || key === 'retail' ? { contactForm: { type: 'form', id: 'form-contact' } } : {}),
    },
    verifyPaths:
      key === 'retail'
        ? ['/', '/about', '/shop', '/products/clay-vase']
        : ['/', '/about', '/en'],
    collections: docs,
    media: mediaManifest,
    notes: 'Catalogue backfill dataset. Fictional content and Toman prices.',
  }

  const dir = writeDataset(key, version, dataset)
  const mediaDir = join(dir, 'media')
  writeFileSync(
    join(mediaDir, 'logo.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
      <rect width="256" height="256" rx="32" fill="${palette.primary}"/>
      <circle cx="128" cy="128" r="70" fill="${palette.background}"/>
      <text x="128" y="146" text-anchor="middle" font-family="serif" font-size="72" fill="${palette.primary}">${brandEn.slice(0, 1)}</text>
    </svg>`,
  )
  for (const [i, product] of products.entries()) {
    writeFileSync(join(mediaDir, product.image.replace(/\.jpg$/, '.svg')), genericImageStyle(product.slug, i, [palette.primary, palette.accent, palette.background]))
  }
  writeFileSync(join(mediaDir, 'hero.jpg.svg'), genericImageStyle(key, 0, [palette.primary, palette.accent, palette.background]))
}

const buildRetail = () =>
  buildCommerceLike({
    key: 'retail',
    siteType: 'store',
    nameFa: 'فروشگاه نمونهٔ خانه',
    nameEn: 'Sample Home Store',
    brandFa: 'خانهٔ نمونه',
    brandEn: 'Sample Home',
    descriptionFa: 'ظرف‌های سرامیکی، پارچه و اشیای کوچک برای خانه.',
    descriptionEn: 'Ceramic vessels, textiles and small objects for the home.',
    palette: { accent: '#8a6a4f', background: '#faf6ef', foreground: '#2f2a25', primary: '#4b3a2f', radius: 'md' },
    categories: [
      { slug: 'ceramics', fa: 'سرامیک', en: 'Ceramics' },
      { slug: 'textiles', fa: 'پارچه', en: 'Textiles' },
      { slug: 'objects', fa: 'اشیای کوچک', en: 'Objects' },
    ],
    products: [
      { slug: 'clay-vase', fa: 'گلدان سفالی', en: 'Clay Vase', category: 'ceramics', price: 480000, image: 'clay-vase.jpg', summaryFa: 'دست‌ساز، لعاب مات', summaryEn: 'Hand-thrown, matte glaze', bodyFa: ['هر گلدان روی چرخ شکل گرفته و با لعاب مات پخته شده است.'], bodyEn: ['Each vase is thrown on the wheel and fired with a matte glaze.'] },
      { slug: 'linen-throw', fa: 'پتوی کتانی', en: 'Linen Throw', category: 'textiles', price: 1250000, image: 'linen-throw.jpg', summaryFa: 'کتان بافته‌شده، ۱۳۰×۱۸۰', summaryEn: 'Woven linen, 130×180', bodyFa: ['پتوی سبک برای شب‌های تابستان.'], bodyEn: ['A light throw for summer evenings.'] },
      { slug: 'brass-candle', fa: 'شمعدان برنجی', en: 'Brass Candle Holder', category: 'objects', price: 690000, image: 'brass-candle.jpg', summaryFa: 'برنج ریخته‌گری‌شده', summaryEn: 'Cast brass', bodyFa: ['با گذشت زمان رنگ برنج گرم‌تر می‌شود.'], bodyEn: ['The brass warms in colour over time.'] },
      { slug: 'stone-bowl', fa: 'کاسهٔ سنگی', en: 'Stone Bowl', category: 'ceramics', price: 540000, image: 'stone-bowl.jpg', summaryFa: 'سنگ تراشیده‌شده', summaryEn: 'Carved stone', bodyFa: ['هر کاسه از یک قطعهٔ سنگ تراشیده شده.'], bodyEn: ['Each bowl is carved from a single piece of stone.'] },
    ],
  })

const buildPortfolio = () =>
  buildCommerceLike({
    key: 'portfolio',
    siteType: 'portfolio',
    nameFa: 'استودیو نمونه',
    nameEn: 'Sample Studio',
    brandFa: 'استودیو نمونه',
    brandEn: 'Sample Studio',
    descriptionFa: 'نمونه‌کارهای یک استودیوی طراحی مستقل.',
    descriptionEn: 'Selected work from an independent design studio.',
    palette: { accent: '#b06a3b', background: '#f7f4ec', foreground: '#1e1e1e', primary: '#1e1e1e', radius: 'none' },
    categories: [
      { slug: 'identity', fa: 'هویت بصری', en: 'Identity' },
      { slug: 'digital', fa: 'دیجیتال', en: 'Digital' },
    ],
    products: [
      { slug: 'studio-identity', fa: 'هویت استودیو', en: 'Studio Identity', category: 'identity', price: 0, image: 'studio-identity.jpg', summaryFa: 'نشان، تایپوگرافی و راهنما', summaryEn: 'Mark, typography and guide', bodyFa: ['یک سیستم بصری آرام برای یک استودیوی معماری.'], bodyEn: ['A quiet visual system for an architecture studio.'] },
      { slug: 'archive-site', fa: 'سایت آرشیو', en: 'Archive Site', category: 'digital', price: 0, image: 'archive-site.jpg', summaryFa: 'آرشیو دیجیتال پروژه‌ها', summaryEn: 'A digital project archive', bodyFa: ['جست‌وجو و فیلتر برای هزاران سند.'], bodyEn: ['Search and filters for thousands of records.'] },
    ],
  })

const buildBusiness = () =>
  buildCommerceLike({
    key: 'business',
    siteType: 'business',
    nameFa: 'شرکت نمونه',
    nameEn: 'Sample Company',
    brandFa: 'شرکت نمونه',
    brandEn: 'Sample Company',
    descriptionFa: 'خدمات مشاورهٔ کسب‌وکار برای شرکت‌های کوچک.',
    descriptionEn: 'Business consulting for small companies.',
    palette: { accent: '#2f6f6a', background: '#f4f8f7', foreground: '#16201f', primary: '#1f4f4b', radius: 'md' },
    categories: [
      { slug: 'strategy', fa: 'استراتژی', en: 'Strategy' },
      { slug: 'operations', fa: 'عملیات', en: 'Operations' },
    ],
    products: [
      { slug: 'growth-sprint', fa: 'اسپرینت رشد', en: 'Growth Sprint', category: 'strategy', price: 0, image: 'growth-sprint.jpg', summaryFa: 'چهار هفته، یک برنامهٔ روشن', summaryEn: 'Four weeks, one clear plan', bodyFa: ['از داده تا تصمیم، در یک بازهٔ کوتاه.'], bodyEn: ['From data to decision in a short sprint.'] },
      { slug: 'ops-audit', fa: 'ممیزی عملیات', en: 'Operations Audit', category: 'operations', price: 0, image: 'ops-audit.jpg', summaryFa: 'شناسایی گلوگاه‌ها', summaryEn: 'Finding the bottlenecks', bodyFa: ['نقشهٔ فرایندها و پیشنهاد اصلاح.'], bodyEn: ['A process map and a prioritised fix list.'] },
    ],
  })

// ---------------------------------------------------------------------------

mkdirSync(outRoot, { recursive: true })
buildCafe()
buildArchitecture()
buildRetail()
buildPortfolio()
buildBusiness()

// Convert the generated SVGs to JPEGs. This is deliberately last so a sharp
// failure leaves the JSON untouched rather than a dataset with missing images.
const convert = async (dir) => {
  const { readdirSync } = await import('node:fs')
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.svg') || name === 'logo.svg') continue
    const svg = readFileSync(join(dir, name))
    const target = join(dir, name.endsWith('.jpg.svg') ? name.replace(/\.svg$/, '') : name.replace(/\.svg$/, '.jpg'))
    await sharp(svg).jpeg({ quality: 86, mozjpeg: true }).toFile(target)
  }
}
const { readdirSync, unlinkSync } = await import('node:fs')
for (const key of readdirSync(outRoot)) {
  for (const versionDir of readdirSync(join(outRoot, key))) {
    if (!/^v\d+$/.test(versionDir)) continue
    const dir = join(outRoot, key, versionDir, 'media')
    await convert(dir)
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.svg') && name !== 'logo.svg') unlinkSync(join(dir, name))
    }
  }
}

console.log('showcase datasets built under showcase-datasets/')
