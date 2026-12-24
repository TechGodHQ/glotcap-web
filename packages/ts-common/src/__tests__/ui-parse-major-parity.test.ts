import { describe, expect, it } from 'vitest'

import { decodeHtmlEntities } from '../parse'
import { renderMarkdown } from '../ui'

/**
 * Parity regression for the UI/content major upgrades (GLOTCAP-97):
 * lucide-react 1.x, marked 18.x, he 2.x, web-vitals 6.x.
 *
 * The expected values below were captured from the pre-upgrade tree at
 * dc1cace (marked 17.0.5 / he 1.2.0) before either dependency moved, so a
 * behaviour change in sanitization or entity decoding fails this test.
 */
const markdownFixtures: Array<{
  name: string
  input: string
  expected: string
}> = [
  {
    name: 'script tag is removed',
    input: "<script>alert('xss')</script>safe text",
    expected: 'safe text',
  },
  {
    name: 'onerror attribute is removed',
    input: '<img src=x onerror="alert(1)">caption',
    expected:
      '<p><img src="x" loading="lazy" decoding="async" referrerpolicy="no-referrer" />caption</p>\n',
  },
  {
    name: 'javascript: href is stripped',
    input: '[click](javascript:alert(1))',
    expected: '<p><a rel="noreferrer" target="_blank">click</a></p>\n',
  },
  {
    name: 'GFM table renders',
    input: '| a | b |\n| --- | --- |\n| 1 | 2 |',
    expected:
      '<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody><tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody></table>\n',
  },
  {
    name: 'single newline becomes a break',
    input: 'line one\nline two',
    expected: '<p>line one<br />line two</p>\n',
  },
  {
    name: 'raw HTML block is stripped',
    input: '<div onclick="x">raw</div>\nafter',
    expected: 'raw\nafter',
  },
  {
    name: 'fenced code escapes markup',
    input: '```js\nconst a = 1 < 2\n```',
    expected: '<pre><code>const a = 1 &lt; 2\n</code></pre>\n',
  },
  {
    name: 'emphasis renders',
    input: '**bold** and *italic*',
    expected: '<p><strong>bold</strong> and <em>italic</em></p>\n',
  },
  {
    name: 'entities inside markdown decode',
    input: 'AT&amp;T &copy; &#8364;',
    expected: '<p>AT&amp;T © €</p>\n',
  },
  {
    name: 'plain text wraps in a paragraph',
    input: 'plain text',
    expected: '<p>plain text</p>\n',
  },
]

const entityFixtures: Array<{ name: string; input: string; expected: string }> =
  [
    { name: 'named amp', input: 'Tom &amp; Jerry', expected: 'Tom & Jerry' },
    {
      name: 'numeric and hex',
      input: '&#39; &#x27; &#8364;',
      expected: "' ' €",
    },
    {
      name: 'double escaped',
      input: '&amp;lt; &amp;amp;',
      expected: '&lt; &amp;',
    },
    {
      name: 'malformed',
      input: '&#; &#x; &nosuch;',
      expected: '&#; &#x; &nosuch;',
    },
    { name: 'missing semicolons', input: '&amp &lt &gt', expected: '& < >' },
    {
      name: 'named copy and euro',
      input: '&copy; 2026 &euro;',
      expected: '© 2026 €',
    },
    {
      name: 'attribute context',
      input: 'a &lt; b &gt; c &quot;q&quot;',
      expected: 'a < b > c "q"',
    },
  ]

describe('renderMarkdown pre-upgrade baseline', () => {
  it.each(markdownFixtures)('$name', ({ input, expected }) => {
    expect(renderMarkdown(input)).toBe(expected)
  })
})

describe('decodeHtmlEntities pre-upgrade baseline', () => {
  it.each(entityFixtures)('$name', ({ input, expected }) => {
    expect(decodeHtmlEntities(input)).toBe(expected)
  })
})
