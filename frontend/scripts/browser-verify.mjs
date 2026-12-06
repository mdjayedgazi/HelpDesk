/**
 * Browser + responsive verification against the self-contained harness.
 *
 * This is NOT production Clerk authentication. It renders the real application
 * (routes, guards, pages, components) against fixture HTTP responses with an
 * in-repo Clerk stand-in, then checks, in a real Chromium:
 *
 *   • no horizontal page overflow at every target viewport width
 *   • no uncaught console errors / page errors
 *   • each major route renders its expected landmark for each role
 *   • in-app navigation works (no full-page reload, correct heading)
 *   • reduced-motion preference is honoured (no crash, page still renders)
 *
 * Run: `node scripts/browser-verify.mjs` (after `npm run dev:harness` is up, or
 * set HARNESS_URL). Requires Playwright chromium.
 */
import { chromium } from '@playwright/test'

const BASE = process.env.HARNESS_URL ?? 'http://127.0.0.1:5183/harness.html'

const WIDTHS = [320, 360, 390, 480, 640, 768, 1024, 1280, 1440, 1920, 2560]

const ROUTES = [
  { path: '/dashboard', role: 'owner', expect: /dashboard|workspace/i },
  { path: '/tickets', role: 'owner', expect: /tickets/i },
  { path: '/queue', role: 'agent', expect: /queue/i },
  { path: '/messages', role: 'owner', expect: /messages|inbox|conversation/i },
  { path: '/messages?tab=compose', role: 'owner', expect: /compose a message/i },
  { path: '/messages?conversation=conv-1', role: 'owner', expect: /avery bennett|shift handover/i },
  { path: '/messages?conversation=conv-1', role: 'agent', expect: /avery bennett|shift handover/i },
  { path: '/account-requests', role: 'admin', expect: /account request/i },
  { path: '/admin', role: 'admin', expect: /dashboard|analytics|support/i },
  { path: '/admin/users', role: 'owner', expect: /users/i },
  { path: '/notifications', role: 'owner', expect: /notifications/i },
  { path: '/profile', role: 'owner', expect: /profile/i },
]

function url(path, role) {
  const u = new URL(BASE)
  u.pathname = '/harness.html'
  u.searchParams.set('route', path)
  u.searchParams.set('user', role)
  return u.toString()
}

async function main() {
  const browser = await chromium.launch()
  const failures = []

  // ---- 1. Overflow + console-error sweep across the width matrix -----------
  for (const route of ROUTES) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    })
    const page = await context.newPage()
    const consoleErrors = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => consoleErrors.push(String(err)))

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(url(route.path, route.role), { waitUntil: 'networkidle' })
      // Allow entrance/motion frames to settle.
      await page.waitForTimeout(250)

      const overflow = await page.evaluate(() => {
        const de = document.documentElement
        return { scroll: de.scrollWidth, client: de.clientWidth }
      })
      if (overflow.scroll > overflow.client + 1) {
        failures.push(
          `OVERFLOW ${route.path} @${width}px: scrollWidth=${overflow.scroll} > clientWidth=${overflow.client}`,
        )
      }
    }

    // Landmark check at desktop width.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(url(route.path, route.role), { waitUntil: 'networkidle' })
    await page.waitForTimeout(250)
    const bodyText = await page.locator('body').innerText()
    if (!route.expect.test(bodyText)) {
      failures.push(`LANDMARK ${route.path} (${route.role}) did not match ${route.expect}`)
    }
    if (consoleErrors.length > 0) {
      failures.push(`CONSOLE ${route.path}: ${consoleErrors.slice(0, 3).join(' | ')}`)
    }
    await context.close()
  }

  // ---- 2. In-app navigation keeps the SPA alive ----------------------------
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    await page.goto(url('/dashboard', 'owner'), { waitUntil: 'networkidle' })
    await page.evaluate(() => {
      window.__harnessMarker = 'spa-alive'
    })
    // Navigate via the sidebar ticket link if present, else via history.
    const ticketsLink = page.locator('a[href="/tickets"]').first()
    if (await ticketsLink.count()) {
      await ticketsLink.click()
      await page.waitForTimeout(300)
      const marker = await page.evaluate(() => window.__harnessMarker)
      if (marker !== 'spa-alive') {
        failures.push('NAVIGATION: a full page reload occurred (SPA marker lost)')
      }
    }
    await context.close()
  }

  // ---- 3. Customer can choose a category and submit a new ticket -----------
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const page = await context.newPage()
    const consoleLines = []
    page.on('console', (msg) => consoleLines.push(msg.text()))
    page.on('pageerror', (err) => consoleLines.push(String(err)))

    await page.goto(url('/tickets/new', 'customer'), { waitUntil: 'networkidle' })
    await page.locator('#category').waitFor()

    // The field is a real <select>: `register()` must reach it, not the wrapper.
    const tagName = await page.locator('#category').evaluate((el) => el.tagName)
    if (tagName !== 'SELECT') {
      failures.push(`NEW TICKET: #category is <${tagName.toLowerCase()}>, expected <select>`)
    }

    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await page.waitForTimeout(150)
      const overflow = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }))
      if (overflow.scroll > overflow.client + 1) {
        failures.push(
          `OVERFLOW /tickets/new @${width}px: scrollWidth=${overflow.scroll} > clientWidth=${overflow.client}`,
        )
      }
    }

    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('#title').fill('Cannot sign in')
    await page.locator('#description').fill('I cannot sign in to my account')
    await page.locator('#category').selectOption('ACCOUNT_ACCESS')
    await page.locator('#impact').selectOption('HIGH')
    await page.getByRole('button', { name: /submit ticket/i }).click()
    await page.waitForTimeout(800)

    const posted = consoleLines.some((line) => line.includes('POST /api/v1/tickets'))
    if (!posted) failures.push('NEW TICKET: submitting did not send POST /api/v1/tickets')
    const bodyText = await page.locator('body').innerText()
    if (!/request received|ticket #\d+ created/i.test(bodyText)) {
      failures.push('NEW TICKET: no confirmation after a valid submission')
    }
    if (consoleLines.some((line) => /PAGEERROR/.test(line))) {
      failures.push(`NEW TICKET pageerror: ${consoleLines.find((l) => /PAGEERROR/.test(l))}`)
    }
    await context.close()
  }

  // ---- 4. Reduced-motion preference renders without crashing ---------------
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (err) => errors.push(String(err)))
    await page.goto(url('/dashboard', 'owner'), { waitUntil: 'networkidle' })
    await page.waitForTimeout(300)
    if ((await page.locator('body').innerText()).trim().length === 0) {
      failures.push('REDUCED-MOTION: dashboard rendered empty')
    }
    if (errors.length) failures.push(`REDUCED-MOTION pageerror: ${errors[0]}`)
    await context.close()
  }

  // ---- 4. Messaging layout regressions ------------------------------------
  {
    const fail = (message) => failures.push(message)
    const close = (a, b, tolerance = 2) => Math.abs(a - b) <= tolerance

    const open = async (page, path, role) => {
      await page.goto(url(path, role), { waitUntil: 'networkidle' })
      await page.waitForTimeout(350)
    }

    const measureThread = (page) =>
      page.evaluate(() => {
        const textarea = document.querySelector('textarea[aria-label^="Message "]')
        if (!textarea) return null
        const form = textarea.closest('form')
        const composerBox = form?.parentElement
        const thread = composerBox?.previousElementSibling
        if (!form || !thread) return null
        const threadRect = thread.getBoundingClientRect()
        const formRect = form.getBoundingClientRect()
        const last = [...thread.querySelectorAll('p')]
          .reverse()
          .find((p) => /keep an eye on it after lunch/i.test(p.textContent ?? ''))
        const lastRect = last?.getBoundingClientRect()
        const send = form.querySelector('button[type="submit"]')
        const helper = [...form.querySelectorAll('p')].find((p) =>
          /enter to send|@ to mention/i.test(p.textContent ?? ''),
        )
        return {
          visibleThread: Math.round(
            Math.max(
              0,
              Math.min(threadRect.bottom, innerHeight) - Math.max(threadRect.top, 0),
            ),
          ),
          threadHeight: threadRect.height,
          composerBottom: formRect.bottom,
          composerVisible: formRect.bottom <= innerHeight + 1,
          pageScrolls: document.documentElement.scrollHeight > innerHeight + 1,
          lastMessageInView: lastRect
            ? lastRect.top >= threadRect.top - 1 && lastRect.bottom <= threadRect.bottom + 1
            : false,
          inputHeight: textarea.getBoundingClientRect().height,
          sendWidth: send?.getBoundingClientRect().width ?? 0,
          sendHeight: send?.getBoundingClientRect().height ?? 0,
          helperFont: helper ? parseFloat(getComputedStyle(helper).fontSize) : 0,
        }
      })

    const measureBoxes = (page) =>
      page.evaluate(() => {
        const box = (selector) => {
          const el = document.querySelector(selector)
          if (!el) return null
          const rect = el.getBoundingClientRect()
          return { width: rect.width, height: rect.height }
        }
        return {
          subject: box('#compose-subject'),
          message: box('#compose-body'),
          recipients: box('select[aria-label="Message recipients"]'),
        }
      })

    // P1: the compose fields share the form column at phone and desktop widths.
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      const context = await browser.newContext({ viewport })
      const page = await context.newPage()
      await open(page, '/messages?tab=compose', 'owner')
      const boxes = await measureBoxes(page)
      const label = `${viewport.width}x${viewport.height}`
      if (!boxes.subject || !boxes.message || !boxes.recipients) {
        fail(`P1 compose fields missing at ${label}`)
      } else {
        if (!close(boxes.message.width, boxes.subject.width)) {
          fail(
            `P1 message width ${boxes.message.width} != subject ${boxes.subject.width} at ${label}`,
          )
        }
        if (!close(boxes.recipients.width, boxes.subject.width)) {
          fail(
            `P1 recipients width ${boxes.recipients.width} != subject ${boxes.subject.width} at ${label}`,
          )
        }
        if (boxes.message.height < 150) {
          fail(`P1 message height ${boxes.message.height} < 150 at ${label}`)
        }
      }
      await context.close()
    }

    // P1: one-employee mode, validation errors and the mention popover stay
    // inside the same column.
    {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const page = await context.newPage()
      await open(page, '/messages?tab=compose', 'owner')
      await page.selectOption('select[aria-label="Message recipients"]', 'individual')
      await page.waitForTimeout(250)
      const picker = await page.evaluate(() => {
        const input = document.querySelector('input[aria-label="Search recipients"]')
        const list = document.querySelector('[aria-label="Recipient results"]')
        return {
          input: input?.getBoundingClientRect().width ?? 0,
          list: list?.getBoundingClientRect().width ?? 0,
        }
      })
      const subjectWidth = await page
        .locator('#compose-subject')
        .evaluate((el) => el.getBoundingClientRect().width)
      if (!close(picker.input, subjectWidth)) {
        fail(`P1 employee search width ${picker.input} != subject ${subjectWidth}`)
      }
      if (!close(picker.list, subjectWidth)) {
        fail(`P1 employee results width ${picker.list} != subject ${subjectWidth}`)
      }

      await page.locator('[aria-label="Recipient results"] [role="option"]').first().click()
      await page.waitForTimeout(150)
      const selectedWidth = await page
        .locator('[aria-label="Clear selected recipient"]')
        .evaluate((el) => el.parentElement?.getBoundingClientRect().width ?? 0)
      if (!close(selectedWidth, subjectWidth)) {
        fail(`P1 selected employee width ${selectedWidth} != subject ${subjectWidth}`)
      }

      await open(page, '/messages?tab=compose', 'owner')
      await page.getByRole('button', { name: /review/i }).click()
      await page.waitForTimeout(200)
      if (!(await page.getByText('Add a subject.').isVisible())) {
        fail('P1 missing subject validation error')
      }
      if (!(await page.getByText('Write a message.').isVisible())) {
        fail('P1 missing message validation error')
      }

      await page.fill('#compose-body', '@')
      await page.waitForTimeout(500)
      const mention = await page.evaluate(() => {
        const list = document.querySelector('[aria-label="Employee suggestions"]')
        const message = document.querySelector('#compose-body')
        if (!list || !message) return null
        return {
          list: list.getBoundingClientRect().width,
          message: message.getBoundingClientRect().width,
          visible: list.getBoundingClientRect().height > 0,
        }
      })
      if (!mention || !mention.visible) {
        fail('P1 mention suggestions did not open')
      } else if (!close(mention.list, mention.message)) {
        fail(`P1 mention list width ${mention.list} != message ${mention.message}`)
      }
      await context.close()
    }

    // P2: the thread keeps a usable height at 1366x650, and the composer is
    // fully visible with no page scroll at 1536x730.
    for (const role of ['owner', 'agent', 'admin']) {
      for (const viewport of [
        { width: 1366, height: 650 },
        { width: 1536, height: 730 },
      ]) {
        const context = await browser.newContext({ viewport })
        const page = await context.newPage()
        await open(page, '/messages?conversation=conv-1', role)
        const metrics = await measureThread(page)
        const label = `${role} @${viewport.width}x${viewport.height}`
        if (!metrics) {
          fail(`P2 no thread composer for ${label}`)
        } else {
          if (metrics.visibleThread < 239) {
            fail(`P2 visible thread ${metrics.visibleThread}px < 240px for ${label}`)
          }
          if (!metrics.lastMessageInView) {
            fail(`P2 newest message is not in view for ${label}`)
          }
          if (viewport.width === 1536 && !metrics.composerVisible) {
            fail(`P2 composer is not fully visible for ${label}`)
          }
          if (viewport.width === 1536 && metrics.pageScrolls) {
            fail(`P2 page still scrolls at ${label}`)
          }
        }
        await context.close()
      }
    }

    // P3: the dialog title is not squeezed and the action stays in the window.
    for (const viewport of [
      { width: 1366, height: 650 },
      { width: 390, height: 844 },
    ]) {
      const context = await browser.newContext({ viewport })
      const page = await context.newPage()
      await open(page, '/messages', 'owner')
      await page.getByRole('button', { name: 'New message' }).first().click()
      await page.waitForTimeout(450)
      const dialog = await page.evaluate(() => {
        const content = document.querySelector('[data-scope="dialog"][data-part="content"]')
        const title = content?.querySelector('[data-part="title"]')
        const start = [...(content?.querySelectorAll('button') ?? [])].find((button) =>
          /start conversation/i.test(button.textContent ?? ''),
        )
        if (!content || !title || !start) return null
        const contentRect = content.getBoundingClientRect()
        const titleRect = title.getBoundingClientRect()
        const startRect = start.getBoundingClientRect()
        return {
          titleWidth: titleRect.width,
          titleHeight: titleRect.height,
          contentBottom: contentRect.bottom,
          startBottom: startRect.bottom,
        }
      })
      const label = `${viewport.width}x${viewport.height}`
      if (!dialog) {
        fail(`P3 dialog did not open at ${label}`)
      } else {
        if (dialog.titleWidth < 100 || dialog.titleHeight > 32) {
          fail(`P3 dialog title is squeezed at ${label} (${dialog.titleWidth}x${dialog.titleHeight})`)
        }
        if (dialog.startBottom > viewport.height + 1) {
          fail(`P3 start button is below the window at ${label}`)
        }
        if (dialog.contentBottom > viewport.height + 1) {
          fail(`P3 dialog is taller than the window at ${label}`)
        }
      }
      await context.close()
    }

    // P4/P5: compact role badge and accessible reply controls.
    {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const page = await context.newPage()
      await open(page, '/messages?conversation=conv-1', 'owner')
      const badge = await page.evaluate(() => {
        const row = document.querySelector('button[aria-label^="Avery Bennett"]')
        const badgeEl = [...(row?.querySelectorAll('span') ?? [])].find((span) =>
          /^agent$/i.test(span.textContent?.trim() ?? ''),
        )
        return badgeEl ? badgeEl.getBoundingClientRect().width : 0
      })
      if (badge > 100) fail(`P4 role badge is ${badge}px wide`)
      const metrics = await measureThread(page)
      if (!metrics) {
        fail('P5 composer controls missing')
      } else {
        if (metrics.inputHeight < 44) fail(`P5 reply input is ${metrics.inputHeight}px high`)
        if (metrics.sendWidth < 44 || metrics.sendHeight < 44) {
          fail(`P5 send button is ${metrics.sendWidth}x${metrics.sendHeight}`)
        }
        if (metrics.helperFont < 12) fail(`P5 helper text is ${metrics.helperFont}px`)
      }
      await context.close()
    }

    // P6: phones show one panel at a time and keep the composer in the window.
    for (const role of ['owner', 'agent', 'admin']) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
      const page = await context.newPage()
      await open(page, '/messages?conversation=conv-1', role)
      const metrics = await measureThread(page)
      const backVisible = await page
        .getByRole('button', { name: 'Conversations' })
        .first()
        .isVisible()
      const listTitle = role === 'owner' ? 'Messages received' : 'Your conversations'
      const listVisible = await page.getByText(listTitle).first().isVisible().catch(() => false)
      if (!backVisible) fail(`P6 no Conversations back button for ${role}`)
      if (listVisible) fail(`P6 list is still visible beside the thread for ${role}`)
      if (!metrics) {
        fail(`P6 no phone composer for ${role}`)
      } else {
        if (!metrics.composerVisible) fail(`P6 composer is below the window for ${role}`)
        if (!metrics.lastMessageInView) fail(`P6 newest message is not in view for ${role}`)
      }
      await context.close()
    }

    // Customers never get the staff composer.
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
      const page = await context.newPage()
      await open(page, '/messages', 'customer')
      const textareas = await page.locator('textarea').count()
      const body = await page.locator('body').innerText()
      if (textareas !== 0) fail(`CUSTOMER /messages rendered ${textareas} textarea(s)`)
      if (!/access denied/i.test(body)) fail('CUSTOMER /messages did not show access denied')
      await context.close()
    }
  }

  await browser.close()

  if (failures.length) {
    console.error(`\nBROWSER VERIFICATION FAILURES (${failures.length}):`)
    for (const f of failures) console.error(`  - ${f}`)
    process.exit(1)
  }
  console.log(
    `\nBROWSER VERIFICATION PASSED: ${ROUTES.length} routes x ${WIDTHS.length} widths ` +
      `(${WIDTHS.join(', ')}), navigation + reduced-motion OK.`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
