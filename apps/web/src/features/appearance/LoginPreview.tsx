import styles from "./Appearance.module.css";

/**
 * The entry screens in miniature, as a wide screen shows them: with an image, the image on the
 * left and the card on the right; without one, the card alone. Decorative: the field around it
 * says what is chosen.
 */
export function LoginPreview({ image }: { image: string | null }) {
	return (
		<div
			className={styles.loginPreview}
			data-with-image={image ? "" : undefined}
			aria-hidden="true"
			data-login-preview=""
		>
			{image ? (
				<span className={styles.loginPreviewImage}>
					<img src={image} alt="" />
				</span>
			) : null}
			<span className={styles.loginPreviewSide}>
				<span className={styles.loginPreviewCard}>
					<span className={styles.loginPreviewLine} />
					<span className={styles.loginPreviewInput} />
					<span className={styles.loginPreviewInput} />
					<span className={styles.loginPreviewButton} />
				</span>
			</span>
		</div>
	);
}
