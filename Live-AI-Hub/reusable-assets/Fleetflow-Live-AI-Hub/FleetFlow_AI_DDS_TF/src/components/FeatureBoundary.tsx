import { Component, type ReactNode } from 'react';

type FeatureBoundaryProps = {
  children: ReactNode;
  fallback: ReactNode;
};

export class FeatureBoundary extends Component<FeatureBoundaryProps> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
