import { BRAND } from '@aetherpay/core';
import type { Metadata } from 'next';
import { PublicPage } from '@/components/public-page';

export const metadata: Metadata = { title: 'Privacy policy' };

const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL;

const SECTIONS: { title: string; body: React.ReactNode }[] = [
  {
    title: 'What we keep',
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>Your wallet address, which is your account.</li>
        <li>
          What you create: projects, agents, limits, skills, their tests and the settings you save.
        </li>
        <li>
          A record of each skill run: which skill, when, how long it took, the price, whether it
          worked, and how many characters went in and out. We do not store the text itself.
        </li>
        <li>Payments and the public blockchain transactions they belong to.</li>
        <li>
          Alert channels you connect, such as a Slack or Telegram address. These are encrypted.
        </li>
      </ul>
    ),
  },
  {
    title: 'What happens to the text you give a skill',
    body: 'We pass it to whoever runs the skill, return the answer and keep neither. A skill made of written instructions runs on Claude, so your text goes to Anthropic. A skill that runs on the seller’s own server sends your text to that server, and the seller may keep it. Each skill page says which kind it is. Do not give a skill passwords, recovery phrases or other people’s private data.',
  },
  {
    title: 'The browser extension',
    body: 'The extension reads a page only when you choose it: the text you selected, or the whole page when you press that button. It sends that text to us to run the skill you picked, as described above. It keeps its sign-in on your own computer and removes it when you disconnect. It does not track the sites you visit, show ads or sell data, and its use of what it collects follows the Chrome Web Store User Data Policy, including the Limited Use rules.',
  },
  {
    title: 'Who else is involved',
    body: 'Privy handles sign-in with Google, email or a wallet and holds that email address; we receive only the wallet address. WalletConnect carries messages to phone wallets. Anthropic runs Claude. Netlify and Railway host the site, the API and the database, and see technical details such as your IP address. We give data to nobody else unless the law requires it, and we never sell it.',
  },
  {
    title: 'Cookies',
    body: 'One cookie keeps you signed in and one protects the sign-in form. Privy adds its own when you use it. There are no advertising or analytics cookies.',
  },
  {
    title: 'Public information',
    body: 'Skills you publish, their scores, your project name as the seller, and any agent record you choose to make public are visible to everyone. Blockchain transactions are public and cannot be deleted by anyone.',
  },
  {
    title: 'Your choices',
    body: (
      <>
        You can disconnect an app, take down a skill or remove an alert channel in the app at any
        time. You can also ask for a copy of your data or for its deletion
        {CONTACT ? (
          <>
            {' '}
            at{' '}
            <a href={`mailto:${CONTACT}`} className="text-[var(--l-cyan)] hover:underline">
              {CONTACT}
            </a>
          </>
        ) : null}
        . We keep payment records for as long as the law requires.
      </>
    ),
  },
  {
    title: 'Changes',
    body: 'If this policy changes, the new version appears here with its date.',
  },
];

export default function Privacy() {
  return (
    <PublicPage
      label="Legal"
      title="Privacy policy"
      intro={
        <>
          What {BRAND} and its browser extension collect, and what they do not. Last updated 14
          December 2026.
        </>
      }
      width="max-w-[780px]"
    >
      <div className="space-y-9">
        {SECTIONS.map((s) => (
          <section key={s.title}>
            <h2 className="text-[23px]">{s.title}</h2>
            <div className="mt-2 text-[16px] leading-relaxed text-[var(--l-dim)]">{s.body}</div>
          </section>
        ))}
      </div>
    </PublicPage>
  );
}
