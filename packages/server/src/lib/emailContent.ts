/**
 * Renders transactional mail bodies: a plaintext part and an HTML part from
 * one description of the message.
 *
 * Email clients need table-based HTML with every style inline, because many
 * of them drop a `<style>` block. Kelpie writes that markup itself, with the
 * styles already inline, so no template engine or CSS inliner runs at send
 * time. The layout is a centred 570px card: a header with a name, the body,
 * an optional button with the raw link as a fallback, and a fixed footer.
 * The wording of the two parts comes from the same fields, so they cannot
 * drift.
 */

/** A link the message asks the reader to follow, rendered as a button in HTML. */
export interface EmailAction {
  /** The sentence above the button. In the plaintext part, the line above the link. */
  readonly instructions: string
  /** The words on the button. The plaintext part does not show them. */
  readonly buttonText: string
  /** An absolute URL. The plaintext part shows it on a line of its own. */
  readonly link: string
}

/**
 * One message, in the order it is shown: `intro`, then `action`, then
 * `outro`. Each part is optional. A line break in `intro` or `outro` starts
 * a new line in the plaintext part.
 */
export interface EmailContent {
  readonly intro?: string
  readonly action?: EmailAction
  readonly outro?: string
}

/** The two parts of one message: `text` is `EmailMessage.body`, `html` is `EmailMessage.html`. */
export interface RenderedEmail {
  readonly text: string
  readonly html: string
}

/**
 * Fixed so rendering is deterministic, and with no year or link: the
 * workspace, not Kelpie, owns the relationship with the recipient.
 */
const FOOTER_LINE = 'Sent by Kelpie.'

/** The name in the header when the caller gives none. */
const DEFAULT_HEADER_NAME = 'Kelpie'

/**
 * Where the name in the header goes when the reader selects it.
 *
 * `'deployment'` links it to the deployment that sent the mail. That is for a
 * reader who can sign in there: a member, or a person who was invited.
 * `'none'` shows the name as text. That is for a reader outside the workspace,
 * such as the person who submitted a form: the deployment's address gives
 * that reader only a sign-in page.
 */
export type EmailHeaderLink = 'deployment' | 'none'

const FONT = "font-family: Arial, 'Helvetica Neue', Helvetica, sans-serif; box-sizing: border-box;"
const BUTTON_COLOR = '#3869D4'

/** Inline styles, one per element kind. Each already holds the font. */
const STYLE = {
  body: `height: 100%; margin: 0; line-height: 1.4; background-color: #F2F4F6; color: #74787E; -webkit-text-size-adjust: none; ${FONT} width: 100%;`,
  wrapper: `${FONT} width: 100%; margin: 0; padding: 0; background-color: #F2F4F6;`,
  cell: FONT,
  masthead: `${FONT} padding: 25px 0; text-align: center;`,
  mastheadName: `${FONT} font-size: 16px; font-weight: bold; color: #2F3133; text-decoration: none; text-shadow: 0 1px 0 white;`,
  card: `${FONT} width: 100%; margin: 0; padding: 0; border-top: 1px solid #EDEFF2; border-bottom: 1px solid #EDEFF2; background-color: #FFF;`,
  inner: `${FONT} width: 570px; margin: 0 auto; padding: 0;`,
  contentCell: `${FONT} padding: 35px;`,
  paragraph: `margin-top: 0; color: #74787E; font-size: 16px; line-height: 1.5em; ${FONT}`,
  buttonTable: `${FONT} width: 100%; margin: 30px auto; padding: 0; text-align: center;`,
  button: `${FONT} display: inline-block; width: 200px; border-radius: 3px; color: #ffffff; font-size: 15px; line-height: 45px; text-align: center; text-decoration: none; -webkit-text-size-adjust: none; mso-hide: all; background-color: ${BUTTON_COLOR};`,
  fallback: `margin-top: 0; color: #74787E; line-height: 1.5em; ${FONT} font-size: 0.80em;`,
  fallbackLink: `color: ${BUTTON_COLOR}; ${FONT}`,
  footer: `${FONT} width: 570px; margin: 0 auto; padding: 0; text-align: center;`,
  footerLine: `margin-top: 0; line-height: 1.5em; ${FONT} color: #AEAEAE; font-size: 12px; text-align: center;`,
} as const

/**
 * Narrow screens: the card and the button take the full width. Clients that
 * keep `<style>` apply it; the others show the 570px layout.
 */
const HEAD = `<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
  <style type="text/css" media="all">
    @media only screen and (max-width: 600px) { .email-body_inner, .email-footer { width: 100% !important; } }
    @media only screen and (max-width: 500px) { .button { width: 100% !important; } }
  </style>
</head>`

/** The name at the top: a link to the deployment, or text when `link` is undefined. */
function mastheadOf(name: string, link: string | undefined): string {
  const nameElement =
    link === undefined
      ? `<span class="email-masthead_name" style="${STYLE.mastheadName}">${name}</span>`
      : `<a class="email-masthead_name" href="${link}" target="_blank" style="${STYLE.mastheadName}">${name}</a>`

  return `<tr>
  <td class="email-masthead" align="center" style="${STYLE.masthead}">
    ${nameElement}
  </td>
</tr>`
}

/** A white card row holding `inner` in the 35px-padded content cell. */
function cardOf(inner: string): string {
  return `<tr>
  <td class="email-body" width="100%" bgcolor="#FFF" style="${STYLE.card}">
    <table class="email-body_inner" align="center" width="570" cellpadding="0" cellspacing="0" style="${STYLE.inner}">
      <tr>
        <td class="content-cell" style="${STYLE.contentCell}">
${inner}
        </td>
      </tr>
    </table>
  </td>
</tr>`
}

function paragraphOf(html: string): string {
  return `<p style="${STYLE.paragraph}">${html}</p>`
}

/**
 * The instructions and the button. Outlook on Windows ignores most CSS on an
 * anchor, so it gets a VML rounded rectangle instead of the styled link.
 */
function actionOf(action: EmailAction): string {
  return `${paragraphOf(action.instructions)}
<!--[if mso]>
  <center>
    <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${action.link}" style="height: 45px; v-text-anchor: middle; width: 200px;" arcsize="10%" stroke="f" fillcolor="${BUTTON_COLOR}">
      <w:anchorlock/>
      <center style="color: #ffffff; font-family: sans-serif; font-size: 15px;">${action.buttonText}</center>
    </v:roundrect>
  </center>
<![endif]-->
<!--[if !mso]><!-->
<table class="body-action" align="center" width="100%" cellpadding="0" cellspacing="0" style="${STYLE.buttonTable}">
  <tr>
    <td align="center" style="${STYLE.cell}">
      <a href="${action.link}" class="button" target="_blank" style="${STYLE.button}">${action.buttonText}</a>
    </td>
  </tr>
</table>
<!--<![endif]-->`
}

/** The raw link under the body, for a client that strips or ignores the button. */
function fallbackOf(action: EmailAction): string {
  return `<p style="${STYLE.fallback}">
  If you're having trouble clicking the "${action.buttonText}" button, please copy and paste the following link into your web browser's address bar:<br>
  <a href="${action.link}" style="${STYLE.fallbackLink}">${action.link}</a>
</p>`
}

function footerOf(): string {
  return `<tr>
  <td style="${STYLE.cell}">
    <table class="email-footer" align="center" width="570" cellpadding="0" cellspacing="0" style="${STYLE.footer}">
      <tr>
        <td class="content-cell" style="${STYLE.contentCell}">
          <p class="sub center" style="${STYLE.footerLine}">${FOOTER_LINE}</p>
        </td>
      </tr>
    </table>
  </td>
</tr>`
}

/**
 * The HTML part. Every string in `content` and `headerName` goes in as it is:
 * the caller escapes text it did not write (see `renderTextEmail`).
 */
function htmlOf(content: EmailContent, headerName: string, headerHref: string | undefined): string {
  const body: string[] = []

  if (content.intro !== undefined) {
    body.push(paragraphOf(content.intro))
  }

  if (content.action !== undefined) {
    body.push(actionOf(content.action))
  }

  if (content.outro !== undefined) {
    body.push(paragraphOf(content.outro))
  }

  const rows = [mastheadOf(headerName, headerHref), cardOf(body.join('\n'))]

  if (content.action !== undefined) {
    rows.push(cardOf(fallbackOf(content.action)))
  }

  rows.push(footerOf())

  return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml">
${HEAD}
<body dir="ltr" style="${STYLE.body}">
  <table class="email-wrapper" width="100%" cellpadding="0" cellspacing="0" bgcolor="#F2F4F6" style="${STYLE.wrapper}">
    <tr>
      <td align="center" style="${STYLE.cell}">
        <table class="email-content" width="100%" cellpadding="0" cellspacing="0" style="${STYLE.wrapper}">
${rows.join('\n')}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

/**
 * Renders one transactional message whose words the caller wrote. The
 * strings go into the HTML part unescaped, so use `renderTextEmail` when a
 * string holds text that a user typed. The footer is fixed text with no link.
 *
 * @param content The parts of the message.
 * @param appBaseUrl The base URL of the deployment that sends the mail. The
 *   name in the header links to it, unless `headerLink` is `'none'`.
 * @param headerName The name in the header: Kelpie's, unless the mail speaks
 *   for a workspace. It goes into the HTML unescaped.
 * @param headerLink `'deployment'` (the default) or `'none'`.
 * @returns The plaintext part and the HTML part.
 */
export function renderEmail(
  content: EmailContent,
  appBaseUrl: string,
  headerName: string = DEFAULT_HEADER_NAME,
  headerLink: EmailHeaderLink = 'deployment',
): RenderedEmail {
  return {
    text: plainTextOf(content),
    html: htmlOf(content, headerName, headerLink === 'none' ? undefined : appBaseUrl),
  }
}

function plainTextOf(content: EmailContent): string {
  const paragraphs: string[] = []

  if (content.intro !== undefined) {
    paragraphs.push(content.intro)
  }

  if (content.action !== undefined) {
    paragraphs.push(`${content.action.instructions}\n\n${content.action.link}`)
  }

  if (content.outro !== undefined) {
    paragraphs.push(content.outro)
  }

  return paragraphs.join('\n\n')
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Escapes text for HTML, and keeps its line breaks as `<br>`. */
function htmlFromText(text: string): string {
  return text.replace(/[&<>"']/gu, (character) => HTML_ESCAPES[character] ?? character).replace(/\r?\n/gu, '<br>')
}

/**
 * Renders a message whose words Kelpie did not write: a form email, whose
 * template an admin wrote and whose values a visitor typed.
 *
 * `renderEmail` puts its strings into the HTML part unescaped, which is right
 * for Kelpie's own fixed copy and wrong for anything else: an answer holding
 * markup would become markup. Here every string is escaped for the HTML part
 * and its line breaks kept. The plaintext part is the text exactly as given.
 * `headerName` is escaped the same way: a workspace name is also text an
 * admin typed. The parameters and the result are as for `renderEmail`.
 */
export function renderTextEmail(
  content: EmailContent,
  appBaseUrl: string,
  headerName: string = DEFAULT_HEADER_NAME,
  headerLink: EmailHeaderLink = 'deployment',
): RenderedEmail {
  const escaped: EmailContent = {
    ...(content.intro === undefined ? {} : { intro: htmlFromText(content.intro) }),
    ...(content.action === undefined
      ? {}
      : {
          action: {
            instructions: htmlFromText(content.action.instructions),
            buttonText: htmlFromText(content.action.buttonText),
            link: htmlFromText(content.action.link),
          },
        }),
    ...(content.outro === undefined ? {} : { outro: htmlFromText(content.outro) }),
  }

  return {
    text: plainTextOf(content),
    html: renderEmail(escaped, appBaseUrl, htmlFromText(headerName), headerLink).html,
  }
}
