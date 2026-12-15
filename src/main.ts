import './style.css';

declare const __SHARED_PRACTICE__: boolean;

if (__SHARED_PRACTICE__) void import('./shared-app');
else void import('./legacy-app');
