import { LICENSE_FEATURES, LICENSE_QUOTAS, UNLIMITED_LICENSE_QUOTA } from '@n8n/constants';
import { mock } from 'vitest-mock-extended';

import { LicenseState } from '../license-state';
import type { LicenseProvider } from '../types';

describe('LicenseState enterprise bypass', () => {
	const restrictiveFeatures = new Set<string>([
		LICENSE_FEATURES.API_DISABLED,
		LICENSE_FEATURES.SHOW_NON_PROD_BANNER,
		LICENSE_FEATURES.AI_GATEWAY_CLOUD_UBB,
		LICENSE_FEATURES.AI_ASSISTANT_CLOUD_UBB_ENTITLEMENT,
	]);

	test('enables every current feature except restrictive flags without a provider', () => {
		const state = new LicenseState();

		for (const feature of Object.values(LICENSE_FEATURES)) {
			expect(state.isLicensed(feature)).toBe(!restrictiveFeatures.has(feature));
		}
	});

	test('handles feature arrays without consulting a provider', () => {
		const state = new LicenseState();

		expect(state.isLicensed([LICENSE_FEATURES.SAML, LICENSE_FEATURES.OIDC])).toBe(true);
		expect(state.isLicensed([LICENSE_FEATURES.SAML, LICENSE_FEATURES.API_DISABLED])).toBe(true);
		expect(state.isLicensed([LICENSE_FEATURES.SHOW_NON_PROD_BANNER, LICENSE_FEATURES.OIDC])).toBe(
			true,
		);
		expect(
			state.isLicensed([LICENSE_FEATURES.API_DISABLED, LICENSE_FEATURES.SHOW_NON_PROD_BANNER]),
		).toBe(false);
		expect(state.isLicensed([])).toBe(false);
	});

	test.each([
		LICENSE_FEATURES.AI_GATEWAY_CLOUD_UBB,
		LICENSE_FEATURES.AI_ASSISTANT_CLOUD_UBB_ENTITLEMENT,
	])('delegates cloud billing entitlement %s to the provider', (feature) => {
		const state = new LicenseState();
		expect(state.isLicensed(feature)).toBe(false);
		const provider = mock<LicenseProvider>();
		state.setLicenseProvider(provider);
		provider.isLicensed.mockReturnValue(false);
		expect(state.isLicensed(feature)).toBe(false);
		provider.isLicensed.mockReturnValue(true);
		expect(state.isLicensed(feature)).toBe(true);
		expect(provider.isLicensed).toHaveBeenCalledWith(feature);
		expect(state.isLicensed([feature, LICENSE_FEATURES.API_DISABLED])).toBe(true);
	});

	test('returns unlimited values for every current quota without a provider', () => {
		const state = new LicenseState();

		for (const quota of Object.values(LICENSE_QUOTAS)) {
			expect(state.getValue(quota)).toBe(UNLIMITED_LICENSE_QUOTA);
		}
	});

	test('delegates non-quota values when a provider is available', () => {
		const provider = mock<LicenseProvider>();
		provider.getValue.mockReturnValue('Enterprise');
		const state = new LicenseState();
		state.setLicenseProvider(provider);

		expect(state.getValue('planName')).toBe('Enterprise');
		expect(provider.getValue).toHaveBeenCalledWith('planName');
	});

	test.each([true, false])('enables local execution limits with provider state %s', (licensed) => {
		const provider = mock<LicenseProvider>();
		provider.isLicensed.mockReturnValue(licensed);
		const state = new LicenseState();
		state.setLicenseProvider(provider);

		expect(state.isExecutionLimitsLicensed()).toBe(true);
		expect(provider.isLicensed).not.toHaveBeenCalled();
	});

	describe('isEnterprisePlan', () => {
		it.each([true, false])('returns %s when the provider returns %s', (enterprise) => {
			const provider = mock<LicenseProvider>();
			provider.isEnterprisePlan.mockReturnValue(enterprise);
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);

			expect(licenseState.isEnterprisePlan()).toBe(enterprise);
		});
	});

	describe('onCertRefresh', () => {
		it('delegates to the provider and returns its unsubscribe function', () => {
			const unsubscribe = vi.fn();
			const onCertRefresh = vi.fn().mockReturnValue(unsubscribe);
			const provider: LicenseProvider = {
				isLicensed: vi.fn(),
				getValue: vi.fn(),
				isEnterprisePlan: vi.fn(),
				onCertRefresh,
			};
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);
			const refreshCallback = vi.fn();

			const result = licenseState.onCertRefresh(refreshCallback);

			expect(onCertRefresh).toHaveBeenCalledWith(refreshCallback);
			expect(result).toBe(unsubscribe);
		});

		it('returns a no-op unsubscribe function when the provider does not support cert refresh', () => {
			const provider: LicenseProvider = {
				isLicensed: vi.fn(),
				getValue: vi.fn(),
				isEnterprisePlan: vi.fn(),
			};
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);

			const unsubscribe = licenseState.onCertRefresh(vi.fn());

			expect(() => unsubscribe()).not.toThrow();
		});
	});
});
