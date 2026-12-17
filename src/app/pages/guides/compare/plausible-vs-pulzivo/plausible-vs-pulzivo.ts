import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { trackConversion } from '../../../../analytics/conversion';
import { PLAUSIBLE_VS } from '../../longtail-copy';

@Component({
  selector: 'app-plausible-vs-pulzivo',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './plausible-vs-pulzivo.html',
  styleUrl: '../../guide.scss',
})
export class PlausibleVsPulzivo {
  readonly trackId = PLAUSIBLE_VS.trackId;
  readonly kicker = PLAUSIBLE_VS.kicker;
  readonly lede = PLAUSIBLE_VS.lede;
  readonly otherName = PLAUSIBLE_VS.otherName;
  readonly tableTitle = PLAUSIBLE_VS.tableTitle;
  readonly tableIntro = PLAUSIBLE_VS.tableIntro;
  readonly tableNote = PLAUSIBLE_VS.tableNote;
  readonly sections = PLAUSIBLE_VS.sections;
  readonly rows = PLAUSIBLE_VS.rows;
  readonly faqs = PLAUSIBLE_VS.faqs;
  readonly related = PLAUSIBLE_VS.related;

  track(location: string): void {
    trackConversion('cta_click', { location });
  }
}
