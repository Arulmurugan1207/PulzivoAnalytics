import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { trackConversion } from '../../../../analytics/conversion';
import { COMPARE_HUB } from '../../longtail-copy';

@Component({
  selector: 'app-compare-hub',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './compare-hub.html',
  styleUrl: '../../guide.scss',
})
export class CompareHub {
  readonly trackId = COMPARE_HUB.trackId;
  readonly kicker = COMPARE_HUB.kicker;
  readonly lede = COMPARE_HUB.lede;
  readonly sections = COMPARE_HUB.sections;
  readonly columns = COMPARE_HUB.columns;
  readonly rows = COMPARE_HUB.rows;
  readonly faqs = COMPARE_HUB.faqs;
  readonly related = COMPARE_HUB.related;

  track(location: string): void {
    trackConversion('cta_click', { location });
  }
}
