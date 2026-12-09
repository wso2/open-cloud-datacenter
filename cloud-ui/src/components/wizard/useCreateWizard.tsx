/**
 * useCreateWizard — the step navigation of the create panels, on Oxygen UI.
 * Same interface as the Fluent UI `useWizard` it replaces (CreateWizard.tsx),
 * which stays until every create panel has moved.
 *
 *   const wizard = useCreateWizard({ steps, issues, onSubmit, onCancel, submitLabel });
 *
 *   <DrawerPanel ...>
 *     <DrawerPanel.Header>... {wizard.tabList}</DrawerPanel.Header>
 *     <DrawerPanel.Body>{wizard.stepContent}</DrawerPanel.Body>
 *     <DrawerPanel.Footer>{wizard.footer}</DrawerPanel.Footer>
 *   </DrawerPanel>
 *
 * The wizard owns navigation state only. Form state lives in the consumer.
 *
 * IMPORTANT: tabList / stepContent / footer are ELEMENTS, not components, and are
 * dropped in as {wizard.stepContent}. If the wizard returned components
 * (re-created every render), React would see a new component type each render
 * and remount the step on every keystroke, stealing focus from form inputs.
 */
import { Alert, AlertTitle, Box, Button, Link, Stack, Tab, Tabs, Typography } from '@wso2/oxygen-ui';
import { type ReactNode, useState } from 'react';
import type { UseWizardOptions } from './CreateWizard';

export type { ValidationIssue, WizardStep } from './CreateWizard';

const REVIEW_TAB_TITLE = 'Review';

export function useCreateWizard({
  steps,
  issues,
  reviewSummary,
  onSubmit,
  onCancel,
  submitLabel,
  submitting = false,
  submitError,
  extraFooterAction,
  extraFooterActionStep,
}: UseWizardOptions) {
  const [stepIndex, setStepIndex] = useState(0);
  const [showAllErrors, setShowAllErrors] = useState(false);

  const lastIndex = steps.length; // Review is always at steps.length
  const isReview = stepIndex === lastIndex;

  const goToStep = (target: number) => {
    if (target === lastIndex) setShowAllErrors(true);
    setStepIndex(target);
  };

  const jumpToIssueStep = (targetId: string) => {
    const idx = steps.findIndex((s) => s.id === targetId);
    if (idx !== -1) setStepIndex(idx);
  };

  const reset = () => {
    setStepIndex(0);
    setShowAllErrors(false);
  };

  const canCreate = issues.length === 0 && !submitting;

  const tabList = (
    <Tabs
      value={stepIndex}
      onChange={(_e, value: number) => goToStep(value)}
      variant="scrollable"
      sx={{ mt: 1 }}
    >
      {steps.map((tab, i) => (
        <Tab key={tab.id} value={i} label={tab.title} />
      ))}
      <Tab value={lastIndex} label={REVIEW_TAB_TITLE} />
    </Tabs>
  );

  const stepContent: ReactNode = !isReview ? (
    <Stack spacing={3}>{steps[stepIndex].content}</Stack>
  ) : (
    <Stack spacing={3}>
      <Box>
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          Review and create
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Review all settings before submitting. Provisioning begins immediately.
        </Typography>
      </Box>

      {showAllErrors && issues.length > 0 && (
        <Alert severity="error">
          <AlertTitle>Fix the following before creating</AlertTitle>
          <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2 }}>
            {issues.map((issue, i) => {
              const stepTitle = steps.find((s) => s.id === issue.targetStep)?.title ?? issue.targetStep;
              return (
                <li key={i}>
                  {issue.message}{' '}
                  <Link component="button" type="button" onClick={() => jumpToIssueStep(issue.targetStep)}>
                    Go to {stepTitle}
                  </Link>
                </li>
              );
            })}
          </Stack>
        </Alert>
      )}

      {reviewSummary}

      {submitError && (
        <Alert severity="error">
          <AlertTitle>Create failed</AlertTitle>
          {submitError}
        </Alert>
      )}
    </Stack>
  );

  const footer = (
    <Stack direction="row" sx={{ justifyContent: 'space-between', width: '100%' }}>
      <Button variant="text" onClick={onCancel} disabled={submitting}>
        Cancel
      </Button>
      <Stack direction="row" spacing={1}>
        {stepIndex > 0 && (
          <Button variant="outlined" onClick={() => setStepIndex((s) => s - 1)} disabled={submitting}>
            Back
          </Button>
        )}
        {extraFooterAction !== undefined && stepIndex === (extraFooterActionStep ?? -1) && (
          <>{extraFooterAction(() => goToStep(stepIndex + 1))}</>
        )}
        {isReview ? (
          <Button variant="contained" onClick={onSubmit} disabled={!canCreate}>
            {submitting ? 'Creating…' : submitLabel}
          </Button>
        ) : (
          <Button variant="contained" onClick={() => goToStep(stepIndex + 1)} disabled={submitting}>
            Next
          </Button>
        )}
      </Stack>
    </Stack>
  );

  return { tabList, stepContent, footer, reset, stepIndex, goToStep };
}
