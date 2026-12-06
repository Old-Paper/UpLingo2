import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { QrCodeSvg } from '../QrCodeSvg';

describe('QrCodeSvg', () => {
  it('renders valid SVG matrix without leaking payload into textContent', () => {
    const secretUrl = 'http://192.168.1.88:8787/widget?t=super_secret_token_abcdef123456';
    render(<QrCodeSvg value={secretUrl} size={152} data-testid="qr-svg" />);

    const svg = screen.getByTestId('qr-svg');
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg).toHaveAttribute('width', '152');
    expect(svg).toHaveAttribute('height', '152');
    const path = svg.querySelector('path');
    expect(path).not.toBeNull();
    expect((path?.getAttribute('d') ?? '').length).toBeGreaterThan(200);
    expect(document.body.textContent).not.toContain('super_secret_token_abcdef123456');
  });
});
