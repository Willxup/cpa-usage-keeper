import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { IconButton } from './IconButton'
import styles from './QuestionMarkHelpButton.module.scss'

type QuestionMarkHelpButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'type'>

export const QuestionMarkHelpButton = forwardRef<HTMLButtonElement, QuestionMarkHelpButtonProps>(
  function QuestionMarkHelpButton({ className, 'aria-label': ariaLabel = 'Help', ...props }, ref) {
    return (
      <IconButton
        {...props}
        ref={ref}
        size="xs"
        variant="subtle"
        ariaLabel={ariaLabel}
        className={`${styles.button} ${className ?? ''}`.trim()}
        data-question-mark-help="true"
      >
        ?
      </IconButton>
    )
  },
)
