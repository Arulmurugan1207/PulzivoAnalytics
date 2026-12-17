import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { trackConversion } from '../../../analytics/conversion';

@Component({
  selector: 'app-switch-from-ga4',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './switch-from-ga4.html',
  styleUrl: '../guide.scss',
})
export class SwitchFromGa4 {
  readonly gaSnippet = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-XXXXXXXX"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-XXXXXXXX');
</script>`;

  readonly pulzivoSnippet = `<script src="https://cdn.pulzivo.com/pulzivo-analytics.min.js" data-api-key="YOUR_API_KEY"></script>`;

  readonly faqs = [
    {
      question: 'Can the Pulzivo script run while GA4 is still installed?',
      answer:
        'Yes. Paste the Pulzivo script in the same head and leave the GA4 tag where it is. Pulzivo does not remove or edit the other tag. Compare the two for a few weeks, then remove GA4 yourself only if you no longer need it.',
    },
    {
      question: 'Will Pulzivo set a cookie or collect personal data?',
      answer:
        'The script sets no cookies and collects no personal data by default. It stores an anonymous visitor id that rotates each calendar day, plus a session id, in localStorage. A stable id is sent only if you call identify() with a value you supply, on the Pro plan. Depending on your region, localStorage can still be regulated. This is not legal advice.',
    },
    {
      question: 'Does my GA4 history move over?',
      answer:
        'Only the CSV you export. In GA4, download Pages and screens or Traffic acquisition, then upload the file in Pulzivo Settings. Pulzivo reads that file. It does not sign in to your Google account, and it does not copy explorations, audiences, or Ads links.',
    },
    {
      question: 'How big is the script, and what does the free plan include?',
      answer:
        'The core script is about 9KB gzip. The free plan is 10,000 events a month on one website, with 30-day retention, and the account does not ask for a credit card. A page view, a click, and a custom event each count toward the 10,000.',
    },
  ];

  readonly related = [
    { href: '/ga4-alternative', label: 'GA4 alternative for small sites' },
    { href: '/compare/google-analytics', label: 'Pulzivo vs Google Analytics' },
    { href: '/docs', label: 'Installation docs' },
    { href: '/pricing', label: 'Pricing' },
    { href: '/cookieless-analytics', label: 'Cookieless analytics' },
  ];

  track(location: string): void {
    trackConversion('cta_click', { location });
  }
}
