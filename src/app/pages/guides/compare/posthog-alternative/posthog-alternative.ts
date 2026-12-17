import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { trackConversion } from '../../../../analytics/conversion';
import { POSTHOG_ALT } from '../../longtail-copy';

@Component({
  selector: 'app-posthog-alternative',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './posthog-alternative.html',
  styleUrl: '../../guide.scss',
})
export class PosthogAlternative {
  readonly trackId = POSTHOG_ALT.trackId;
  readonly kicker = POSTHOG_ALT.kicker;
  readonly lede = POSTHOG_ALT.lede;
  readonly otherName = POSTHOG_ALT.otherName;
  readonly tableTitle = POSTHOG_ALT.tableTitle;
  readonly tableIntro = POSTHOG_ALT.tableIntro;
  readonly tableNote = POSTHOG_ALT.tableNote;
  readonly sections = POSTHOG_ALT.sections;
  readonly rows = POSTHOG_ALT.rows;
  readonly faqs = POSTHOG_ALT.faqs;
  readonly related = POSTHOG_ALT.related;

  track(location: string): void {
    trackConversion('cta_click', { location });
  }
}
